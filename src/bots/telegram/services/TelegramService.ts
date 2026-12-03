import type { TelegramPollingClient } from './TelegramPollingClient.js';
import type { PhotoSize } from 'node-telegram-bot-api';
import type { RunChatImageInput } from "../../../services/RunChatService.js";

export interface TelegramService {
  getBot(): TelegramPollingClient;
  sendMessageToClient(chatId: string, text: string): Promise<void>;
  sendImageMessageToClient(chatId: string, imageUrl: string): Promise<void>;
  downloadPhoto(photos: readonly PhotoSize[]): Promise<RunChatImageInput>;
}
