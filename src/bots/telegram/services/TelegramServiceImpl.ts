import { inject, injectable } from "inversify";
import type { PhotoSize } from 'node-telegram-bot-api';
import { TelegramService } from "./TelegramService.js";
import { sendBotDeliveryText } from "../../../services/BotDeliveryText.js";
import { downloadImage, MAX_IMAGE_BYTES, AttachmentDownloadError } from "../../../services/AttachmentDownload.js";
import type { RunChatImageInput } from "../../../services/RunChatService.js";
import { config } from "../../../config/config.js";
import TYPES from '../../../di/types.js';
import type { LoggerService } from '../../../services/interfaces/LoggerService.js';
import { TelegramPollingClient } from './TelegramPollingClient.js';

@injectable()
export class TelegramServiceImpl implements TelegramService {
  private readonly bot: TelegramPollingClient;

  constructor(@inject(TYPES.LoggerService) logger: LoggerService) {
    this.bot = new TelegramPollingClient(config.telegramApiKey, logger);
  }

  async sendMessageToClient(chatId: string, outputMessage: string): Promise<void> {
    await sendBotDeliveryText(outputMessage, 4096, text => this.bot.api.sendMessage({ chat_id: chatId, text }));
  }

  async sendImageMessageToClient(chatId: string, imageUrl: string): Promise<void> {
    await this.bot.api.sendPhoto({ chat_id: chatId, photo: imageUrl });
  }

  async downloadPhoto(photos: readonly PhotoSize[]): Promise<RunChatImageInput> {
    const photo = [...photos]
      .filter(candidate => candidate.file_size === undefined || candidate.file_size <= MAX_IMAGE_BYTES)
      .sort((left, right) => right.width * right.height - left.width * left.height)[0];

    if (!photo) {
      throw new AttachmentDownloadError('No photo fits the 10 MiB image limit.');
    }

    try {
      const url = await this.bot.getFileLink(photo.file_id);
      const bytes = await downloadImage(url);

      return { type: 'base64', data: bytes.toString('base64'), mimeType: 'image/jpeg' };
    } catch (error: unknown) {
      if (error instanceof AttachmentDownloadError) throw error;

      throw new AttachmentDownloadError('The Telegram photo could not be downloaded.');
    }
  }

  getBot(): TelegramPollingClient {
    return this.bot;
  }
}
