import { commandArguments } from '../../../../common/commands/CommandInput.js';
import { normalizeBotOutput } from '../../../../common/mediator/BotOutput.js';
import { Attachment, Collection } from 'discord.js';
import { inject, injectable } from 'inversify';
import { DiscordCommandContext } from '../contexts/DiscordCommandContext.js';
import TYPES from '../../../../di/types.js';
import { LoggerService } from '../../../../services/interfaces/LoggerService.js';
import {
  botRunFailureMessage,
  RunChatFailure,
  RunChatService,
} from '../../../../services/RunChatService.js';
import { Command } from '../../../../common/commands/index.js';
import { createDiscordConversationReference } from '../../conversations/DiscordConversationReference.js';
import { isDiscordImageAttachment } from '../DiscordMedia.js';
import { requireBotUserSession, type BotUserSession } from '../../../../services/AuthService.js';

type ChatMode = 'run-poll' | 'run-sse';

interface ParsedChatFlags {
  mode: ChatMode;
  providerStreamingEnabled?: boolean;
  message: string;
  showHelp?: boolean;
}

@injectable()
export class DiscordChatCommand implements Command<DiscordCommandContext> {
  public readonly prefix = '!chat';

  constructor(
    @inject(TYPES.LoggerService) private loggerService: LoggerService,
    @inject(TYPES.RunChatService) private runChatService: RunChatService,
  ) {}

  async execute(context: DiscordCommandContext) {
    const { message } = context;
    const session = requireBotUserSession(context.botSession);
    const rawInput = context.argsText ?? commandArguments(message.content, this.prefix);
    const conversationReference = createDiscordConversationReference(
      message.channel.id,
      message.channel.isThread() ? message.channel.name : undefined,
    );

    try {
      const parsed = this.parseFlags(rawInput);

      if (parsed.showHelp) {
        return this.getHelpText();
      }

      if (!parsed.message) {
        return 'Please provide a message.\n\n' + this.getHelpText();
      }

      const images = this.extractImages(message.attachments);

      if (images.length > 0) {
        this.loggerService.debug(`Discord message contains ${images.length} attachments`);
      }

      if (context.interactive) {
        await context.interactive.chat(parsed.message, {
          images: images.length ? images : undefined,
          polling: parsed.mode === 'run-poll',
          providerStreamingEnabled: parsed.providerStreamingEnabled,
        });

        return '';
      }

      if (parsed.mode === 'run-poll') {
        return await this.handleRunPolling(
          session,
          conversationReference,
          parsed.message,
          images.length > 0 ? images : undefined,
          parsed.providerStreamingEnabled,
        );
      }

      return await this.handleRunSse(
        session,
        conversationReference,
        parsed.message,
        images.length > 0 ? images : undefined,
        parsed.providerStreamingEnabled,
      );
    } catch (error: unknown) {
      if (error instanceof DiscordChatInputError) {
        return error.message;
      }

      this.loggerService.error(
        `Discord chat command failed: ${error instanceof RunChatFailure ? error.code : 'unknown'}`,
      );
      return botRunFailureMessage(error);
    }
  }

  private parseFlags(rawInput: string): ParsedChatFlags {
    let message = rawInput.trim();
    let mode: ChatMode = 'run-sse';
    let providerStreamingEnabled = false;

    while (message.startsWith('--')) {
      const token = message.match(/^\S+/)?.[0] ?? '';
      const flag = token.toLowerCase();

      message = message.slice(token.length).trimStart();

      if (flag === '--') break;

      if (flag === '--help') {
        return { mode, providerStreamingEnabled, message: '', showHelp: true };
      }

      if (flag === '--poll') {
        mode = 'run-poll';
      } else if (flag === '--provider-stream') {
        providerStreamingEnabled = true;
      } else {
        throw new DiscordChatInputError(`Unknown flag: ${token}.\n\n${this.getHelpText()}`);
      }
    }

    return { mode, providerStreamingEnabled, message };
  }

  private async handleRunPolling(
    session: BotUserSession,
    conversationReference: ReturnType<typeof createDiscordConversationReference>,
    userMessage: string,
    images?: { type: 'url'; data: string }[],
    providerStreamingEnabled?: boolean,
  ): Promise<string> {
    const response = await this.runChatService.sendMessageWithRunDetailed(
      session,
      conversationReference,
      userMessage,
      images,
      providerStreamingEnabled,
    );

    this.loggerService.info(
      `Discord polling run finished. runId=${response.runId}, finalStatus=${response.finalStatus}`,
    );

    if (response.finalStatus === 'cancelled') {
      const notice = response.cancellationNotice ?? 'Generation stopped.';

      return response.content.length
        ? `${notice}\n\n${this.formatContent(response.content)}`
        : notice;
    }

    return this.formatContent(response.content);
  }

  private async handleRunSse(
    session: BotUserSession,
    conversationReference: ReturnType<typeof createDiscordConversationReference>,
    userMessage: string,
    images?: { type: 'url'; data: string }[],
    providerStreamingEnabled?: boolean,
  ): Promise<string> {
    let streamedText = '';
    let sawMessageCompleted = false;
    let wasCancelled = false;

    const response = await this.runChatService.sendMessageWithRunStream(
      session,
      conversationReference,
      userMessage,
      {
        onRunCreated: async (runId, conversationId) => {
          this.loggerService.info(
            `Discord SSE run created. runId=${runId}, conversationId=${conversationId}`,
          );
        },
        onMessageDelta: async (delta) => {
          streamedText += delta;
        },
        onMessageCompleted: async () => {
          sawMessageCompleted = true;
          this.loggerService.debug('Received message.completed');
        },
        onToolCall: async (toolName) => {
          this.loggerService.debug(`Tool called: ${toolName}`);
        },
        onRunCancelled: async () => {
          wasCancelled = true;
          this.loggerService.warn('Run was cancelled');
        },
        onError: async (data) => {
          const code =
            typeof data?.errorCode === 'string'
              ? data.errorCode
              : typeof data?.code === 'string'
                ? data.code
                : 'unknown';

          this.loggerService.error(`Run stream failed: ${code}`);
        },
      },
      images,
      providerStreamingEnabled,
    );

    this.loggerService.info(
      `Run SSE finished. runId=${response.runId}, providerStreamingEnabled=${providerStreamingEnabled ?? 'auto'}, ` +
      `deltaLength=${streamedText.length}, sawMessageCompleted=${sawMessageCompleted}, wasCancelled=${wasCancelled}`,
    );

    if (wasCancelled || response.outcome === 'cancelled') {
      const partialText = response.text || streamedText;

      return this.formatStoppedOutput(partialText);
    }

    const completedContent = normalizeBotOutput(response.result?.message);

    if (response.outcome === 'completed' && completedContent?.length) {
      return this.formatContent(completedContent);
    }

    return response.text || streamedText || 'No assistant message returned.';
  }

  private formatStoppedOutput(partialText?: string): string {
    const trimmed = partialText?.trim();

    if (!trimmed) {
      return 'Generation stopped.';
    }

    return `Generation stopped.\n\nPartial output:\n${trimmed}`;
  }

  private extractImages(
    attachments: Collection<string, Attachment>,
  ): { type: 'url'; data: string }[] {
    return [...attachments.values()].filter(isDiscordImageAttachment).map((attachment) => ({
      type: 'url' as const,
      data: attachment.url,
    }));
  }

  private formatContent(content: { type: string; text?: string; url?: string }[]): string {
    if (!content.length) {
      return 'No assistant message returned.';
    }

    const textResponse = content.filter((item) => item.type === 'text');
    const imageResponse = content.filter((item) => item.type === 'image');

    if (imageResponse.length > 0) {
      if (textResponse.length > 0) {
        return `${textResponse.map((item) => item.text).join('\n')}\n${imageResponse.map((item) => item.url).join('\n')}`;
      }

      return imageResponse.map((item) => item.url).join('\n');
    }

    return (
      textResponse.map((item) => item.text).join('\n') || 'No text content in assistant message.'
    );
  }

  private getHelpText(): string {
    return [
      '!chat <message>',
      '',
      'In a DM, send your message directly. In a server, mention GAIA or reply to its message.',
      'You can attach an image to your message.',
      'Use !help for available commands.',
    ].join('\n');
  }
}

class DiscordChatInputError extends Error {}
