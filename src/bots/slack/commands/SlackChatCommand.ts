import { injectable, inject, optional } from 'inversify';
import { SlackMessageHandlerContext } from './contexts/SlackMessageHandlerContext.js';
import { SlackMessageCommand } from './SlackMessageCommand.js';
import TYPES from '../../../di/types.js';
import {
  botRunFailureMessage,
  type RunChatImageInput,
  RunChatService,
} from '../../../services/RunChatService.js';
import { LoggerService } from '../../../services/interfaces/LoggerService.js';
import { config } from '../../../config/config.js';
import { requireBotUserSession } from '../../../services/AuthService.js';
import {
  downloadImage,
  MAX_MESSAGE_IMAGES,
  AttachmentDownloadError,
} from '../../../services/AttachmentDownload.js';
import { BotDeliveryFailure } from '../../../services/BotDeliveryClient.js';
import {
  botDeliveryFailureMessage,
  sendBotDeliveryText,
} from '../../../services/BotDeliveryText.js';
import { commandArguments } from '../../../common/commands/CommandInput.js';
import { AudioTranscriptionService } from '../../../services/AudioTranscriptionService.js';
import { audioPrompt, slackAudioAttachment } from '../../../common/interactive/BotAudio.js';

interface SlackImageFile {
  mimetype: string;
  url_private_download: string;
  name?: string | null;
}

@injectable()
export class SlackChatCommand implements SlackMessageCommand {
  public readonly prefix = '!chat';

  constructor(
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.RunChatService) private readonly runChatService: RunChatService,
    @inject(TYPES.AudioTranscriptionService)
    @optional()
    private readonly transcription?: AudioTranscriptionService,
  ) {}

  async execute(context: SlackMessageHandlerContext): Promise<void> {
    const { message, say, conversationScope } = context;

    if (!('user' in message) || typeof message.user !== 'string') {
      this.loggerService.warn('Slack message missing user ID');
      return;
    }

    const rawCommandText = context.commandText ?? message.text ?? '';
    const prompt = context.argsText ?? commandArguments(rawCommandText, this.prefix);

    try {
      const { userMessage, images } = await this.prepareAttachments(context, prompt);

      if (!userMessage.trim() && images.length === 0) {
        return;
      }

      if (context.interactive) {
        await context.interactive.chat(userMessage, { images: images.length ? images : undefined });

        return;
      }

      const response = await this.runChatService.sendMessageWithRun(
        requireBotUserSession(context.botSession),
        conversationScope.reference,
        userMessage,
        images.length > 0 ? images : undefined,
      );

      const textResponse = response.filter((content) => content.type === 'text');
      const imageResponse = response.filter((content) => content.type === 'image');

      let reply = '';

      if (textResponse.length > 0) {
        reply += textResponse.map((content) => content.text).join('\n');
      }

      if (imageResponse.length > 0) {
        if (reply.length > 0) reply += '\n';

        reply += imageResponse.map((content) => content.url).join('\n');
      }

      await sendBotDeliveryText(reply || '_No response from GAIA._', 4000, async (chunk) => {
        const result = await say(chunk);

        if (!result.ok || result.response_metadata?.warnings?.includes('message_truncated')) {
          throw new BotDeliveryFailure('platform_incomplete_delivery', false, 'unknown');
        }
      });
    } catch (error: unknown) {
      this.loggerService.error('SlackChatCommand failed.');

      const notice =
        botDeliveryFailureMessage(error) ??
        (error instanceof AttachmentDownloadError ? error.message : botRunFailureMessage(error));

      try {
        const result = await say(notice);

        if (!result.ok || result.response_metadata?.warnings?.includes('message_truncated')) {
          this.loggerService.error('[SlackBot] Failed to send bounded error notice');
        }
      } catch {
        this.loggerService.error('[SlackBot] Failed to send bounded error notice');
      }
    }
  }

  private async prepareAttachments(context: SlackMessageHandlerContext, userMessage: string) {
    const { message } = context;
    const attachments: readonly unknown[] =
      'files' in message && Array.isArray(message.files) ? message.files : [];
    const files = attachments.filter((file): file is SlackImageFile => this.isImageFile(file));

    if (files.length > MAX_MESSAGE_IMAGES) {
      throw new AttachmentDownloadError(`Send at most ${MAX_MESSAGE_IMAGES} images per message.`);
    }

    const images: RunChatImageInput[] = [];

    const audio = attachments.map(slackAudioAttachment).filter((file) => file !== undefined);

    if (audio.length > 4)
      throw new AttachmentDownloadError('Send at most four audio attachments per message.');

    if (audio.length) {
      if (!this.transcription) throw new Error('Audio transcription is unavailable');

      const transcripts: string[] = [];

      for (const attachment of audio) {
        transcripts.push(
          await this.transcription.transcribe(
            {
              ...attachment,
              headers: { Authorization: `Bearer ${config.slackBotToken}` },
            },
            requireBotUserSession(context.botSession),
          ),
        );
      }

      userMessage = audioPrompt(userMessage, transcripts);
    }

    for (const file of files) {
      const buffer = await this.fetchSlackFileAsBuffer(
        file.url_private_download,
        config.slackBotToken,
      );

      images.push({
        type: 'base64',
        data: buffer.toString('base64'),
        mimeType: file.mimetype,
      });
    }

    return { userMessage, images };
  }

  private isImageFile(file: unknown): file is SlackImageFile {
    return (
      typeof file === 'object' &&
      file !== null &&
      'mimetype' in file &&
      typeof file.mimetype === 'string' &&
      file.mimetype.startsWith('image/') &&
      'url_private_download' in file &&
      typeof file.url_private_download === 'string' &&
      file.url_private_download.length > 0 &&
      (!('name' in file) || file.name === null || typeof file.name === 'string')
    );
  }

  async fetchSlackFileAsBuffer(url: string, token: string): Promise<Buffer> {
    return downloadImage(url, { headers: { Authorization: `Bearer ${token}` } });
  }
}
