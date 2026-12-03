import { Message } from 'discord.js';
import type { BotUserSession } from '../../../../services/AuthService.js';
import type { BotInteractionContext } from '../../../../common/interactive/BotResponder.js';

export interface DiscordCommandContext {
  message: Message;
  userId: string;
  argsText?: string;
  botSession?: BotUserSession;
  interactive?: BotInteractionContext;
}
