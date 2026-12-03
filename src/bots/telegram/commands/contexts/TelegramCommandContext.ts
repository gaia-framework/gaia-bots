import type { Message } from 'node-telegram-bot-api';
import type { BotUserSession } from '../../../../services/AuthService.js';
import type { BotInteractionContext } from '../../../../common/interactive/BotResponder.js';

export interface TelegramCommandContext {
  message: Message;
  userId: string;
  botSession?: BotUserSession;
  interactive?: BotInteractionContext;
  commandText?: string;
  commandPrefix?: string;
  argsText?: string;
  isExplicitCommand?: boolean;
}
