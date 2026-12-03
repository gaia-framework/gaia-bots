import type { Message } from 'node-telegram-bot-api';
import { MessageHandlerContext } from "../../../../common/handlers/index.js";

export interface TelegramHandlerContext extends MessageHandlerContext {
  message: Message;
  userId: string;
}