import type { BotUserSession } from '../../services/AuthService.js';
import type { BotInteractionContext } from '../interactive/BotResponder.js';

export interface MessageHandlerContext {
  message: unknown;
  userId?: string;
  botSession?: BotUserSession;
  interactive?: BotInteractionContext;
  [key: string]: unknown;
}

export interface InteractionHandlerContext {
  interaction: unknown;
  userId: string;
  botSession?: BotUserSession;
  interactive?: BotInteractionContext;
  [key: string]: unknown;
}
