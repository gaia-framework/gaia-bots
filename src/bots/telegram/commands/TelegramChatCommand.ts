import { inject, injectable, optional } from 'inversify';
import { TelegramCommandContext } from './contexts/TelegramCommandContext.js';
import { TelegramCommand } from './base/TelegramCommand.js';
import TYPES from '../../../di/types.js';
import { TelegramServiceImpl } from '../services/TelegramServiceImpl.js';
import { LoggerService } from '../../../services/interfaces/LoggerService.js';
import {
  botRunFailureMessage,
  RunChatService,
  type RunChatImageInput,
} from '../../../services/RunChatService.js';
import { requireBotUserSession } from '../../../services/AuthService.js';
import { AttachmentDownloadError } from '../../../services/AttachmentDownload.js';
import { AudioTranscriptionService } from '../../../services/AudioTranscriptionService.js';
import {
  audioPrompt,
  audioTypeFromFilename,
  supportedAudioType,
} from '../../../common/interactive/BotAudio.js';

@injectable()
export class TelegramChatCommand implements TelegramCommand {
  public readonly prefix = 'chat';
  public readonly aliases = ['/chat', '!chat'];
  public readonly description = 'Chat with GAIA';

  constructor(
    @inject(TYPES.TelegramService) private readonly telegramService: TelegramServiceImpl,
    @inject(TYPES.LoggerService) private readonly loggerService: LoggerService,
    @inject(TYPES.RunChatService) private readonly runChatService: RunChatService,
    @inject(TYPES.AudioTranscriptionService)
    @optional()
    private readonly transcription?: AudioTranscriptionService,
  ) {}

  private audioFileName(message: TelegramCommandContext['message']): string {
    if (message.audio && 'file_name' in message.audio && typeof message.audio.file_name === 'string') {
      return message.audio.file_name;
    }

    return message.voice ? 'voice.ogg' : 'audio';
  }

  async execute(context: TelegramCommandContext): Promise<unknown> {
    const message = context.message;
    this.loggerService.debug('[TelegramBot] Chat command received');

    try {
      const conversationReference = {
        source: 'telegram',
        sourceConversationId: message.chat.id.toString(),
      };

      let userMessage = '';
      let images: RunChatImageInput[] | undefined;

      if (message.text) {
        userMessage = context.argsText ?? message.text;
      } else if (message.photo) {
        images = [await this.telegramService.downloadPhoto(message.photo)];

        userMessage = message.caption ?? '';
      }

      const audio = message.voice ?? message.audio;

      if (audio) {
        const fileName = this.audioFileName(message);
        const contentType = audio.mime_type
          ?? (message.voice ? 'audio/ogg' : audioTypeFromFilename(fileName));

        if (!supportedAudioType(contentType) || !this.transcription) {
          return 'Use an OGG/Opus voice note or an MP3, MP4, WAV or WebM audio attachment.';
        }

        const bot = this.telegramService.getBot();
        const url = await bot.getFileLink(audio.file_id);
        const transcript = await this.transcription.transcribe(
          {
            url,
            size: audio.file_size,
            name: fileName,
            contentType: contentType!,
          },
          requireBotUserSession(context.botSession),
        );

        userMessage = audioPrompt(message.caption ?? userMessage, [transcript]);
      }

      if (context.interactive) {
        await context.interactive.chat(userMessage, { images });

        return undefined;
      }

      const response = await this.runChatService.sendMessageWithRun(
        requireBotUserSession(context.botSession),
        conversationReference,
        userMessage,
        images,
      );

      return response;
    } catch (error: unknown) {
      this.loggerService.error('TelegramChatCommand failed.');
      return error instanceof AttachmentDownloadError ? error.message : botRunFailureMessage(error);
    }
  }
}
