import DiscordAbstractFileHandler from './DiscordAbstractFileHandler.js';
import axios from 'axios';
import type { Attachment } from 'discord.js';
import { inject, injectable, named } from 'inversify';
import { DiscordCommandDispatcher } from '../../dispatchers/DiscordCommandDispatcher.js';
import { DiscordMessageHandlerContext } from '../contexts/DiscordMessageHandlerContext.js';
import TYPES from '../../../../di/types.js';
import { LoggerService } from '../../../../services/interfaces/LoggerService.js';
import { Mediator } from '../../../../common/mediator/index.js';
import { normalizeDiscordCommandContent } from '../../messages/DiscordCommandInput.js';
import { BotDeliveryFailure } from '../../../../services/BotDeliveryClient.js';
import { sendDiscordTypingIndicator } from '../../messages/DiscordTypingIndicator.js';

@injectable()
export class DiscordTextFileHandler extends DiscordAbstractFileHandler<DiscordMessageHandlerContext> {
  private readonly fileExtensions = ['.txt'];

  constructor(
    @inject(TYPES.DiscordCommandDispatcher) private readonly commandManager: DiscordCommandDispatcher,
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.Mediator) @named('discord') private readonly discordMediator: Mediator,
  ) {
    super();
  }

  canHandle(context: DiscordMessageHandlerContext): boolean {
    const message = context.message;

    return (
      message.attachments.size > 0 &&
      message.attachments.every(attachment =>
        this.fileExtensions.some(extension => attachment.name.toLowerCase().endsWith(extension)),
      )
    );
  }

  async handle(context: DiscordMessageHandlerContext) {
    const txtAttachment = this.getAttachmentsByType(context.message, '.txt');

    if (txtAttachment && txtAttachment.length > 0) {
      await this.processTxtAttachment(context, txtAttachment);
    }
  }

  private async processTxtAttachment(
    context: DiscordMessageHandlerContext,
    txtAttachment: Attachment[],
  ) {
    const message = context.message;

    try {
      const commandText = normalizeDiscordCommandContent(message.content, message.client?.user?.id);
      let commandPrefix = commandText.split(/\s+/, 1)[0].toLowerCase();
      let hasCommand = this.commandManager.hasCommand(commandPrefix);

      this.loggerService.debug('[DiscordBot] Text attachment processing started');

      // Bound both declared attachment size and actual downloaded/decompressed bytes.
      const maxBytes = 1024 * 1024;

      if (txtAttachment[0].size > maxBytes) throw new Error('Text attachment too large');

      const response = await axios.get<string>(txtAttachment[0].url, {
        responseType: 'text',
        transformResponse: [data => data],
        timeout: 30_000,
        maxContentLength: maxBytes,
        maxBodyLength: maxBytes,
        signal: AbortSignal.timeout(30_000),
      });

      let fileContent = response.data;

      if (!hasCommand) {
        const commandPrefixFromFile = fileContent.trim().split(/\s+/, 1)[0].toLowerCase();

        hasCommand = this.commandManager.hasCommand(commandPrefixFromFile);

        if (hasCommand) {
          commandPrefix = commandPrefixFromFile;
          fileContent = fileContent.trim().slice(commandPrefixFromFile.length).trimStart();
          message.content = `${commandPrefixFromFile} ${fileContent}`;
        }
      } else {
        const commandArguments = commandText.slice(commandPrefix.length).trimStart();

        const argumentsPrefix = commandArguments ? `${commandArguments} ` : '';
    message.content = `${commandPrefix} ${argumentsPrefix}${fileContent}`;
      }

      if (!hasCommand) throw new Error('Unsupported text command');

      void sendDiscordTypingIndicator(message.channel, this.loggerService);

      await this.commandManager.execute(commandPrefix, context);
    } catch (error: unknown) {
      if (error instanceof BotDeliveryFailure) throw error;

      this.loggerService.warn('[DiscordBot] Text attachment processing failed');
      await this.discordMediator.sendMessageToClient('GAIA could not process that text attachment.', {
        message: context.message,
        userId: context.userId,
        botSession: context.botSession,
      });
    }
  }
}
