import DiscordAbstractFileHandler from './DiscordAbstractFileHandler.js';
import { inject, injectable, named } from 'inversify';
import { DiscordCommandDispatcher } from '../../dispatchers/DiscordCommandDispatcher.js';
import { DiscordMessageHandlerContext } from '../contexts/DiscordMessageHandlerContext.js';
import { LoggerService } from '../../../../services/interfaces/LoggerService.js';
import TYPES from '../../../../di/types.js';
import { Mediator } from '../../../../common/mediator/index.js';
import { requireBotUserSession } from '../../../../services/AuthService.js';
import { AudioTranscriptionService } from '../../../../services/AudioTranscriptionService.js';
import { BotDeliveryFailure } from '../../../../services/BotDeliveryClient.js';
import { sendDiscordTypingIndicator } from '../../messages/DiscordTypingIndicator.js';

@injectable()
export class DiscordAudioFileHandler extends DiscordAbstractFileHandler<DiscordMessageHandlerContext> {
  private readonly fileExtensions = ['.mp3', '.mp4', '.wav'];

  constructor(
    @inject(TYPES.DiscordCommandDispatcher) private readonly commandManager: DiscordCommandDispatcher,
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.Mediator) @named('discord') private readonly discordMediator: Mediator,
    @inject(TYPES.AudioTranscriptionService) private readonly transcriptionService: AudioTranscriptionService,
  ) {
    super();
  }

  canHandle(context: DiscordMessageHandlerContext): boolean {
    return context.message.attachments.size > 0
      && context.message.attachments.every(attachment =>
        this.fileExtensions.some(extension => attachment.name.toLowerCase().endsWith(extension)));
  }

  async handle(context: DiscordMessageHandlerContext): Promise<void> {
    try {
      const session = requireBotUserSession(context.botSession);

      if (!this.canHandle(context)) return;

      const transcriptions: string[] = [];

      void sendDiscordTypingIndicator(context.message.channel, this.loggerService);

      for (const attachment of context.message.attachments.values()) {
        transcriptions.push(await this.transcriptionService.transcribe(attachment, session));
      }

      context.message.content = `!chat Summarize transcription:\n${transcriptions.join('\n\n')}`;
      await this.commandManager.execute('!chat', context);
    } catch (error: unknown) {
      if (error instanceof BotDeliveryFailure) throw error;

      this.loggerService.error('[DiscordBot] Audio attachment processing failed');
      await this.discordMediator.sendMessageToClient(
        'GAIA could not process that audio attachment. Use an MP3, MP4, or WAV file up to 25 MiB and try again.',
        context,
      );
    }
  }
}
