import type { Message } from 'discord.js';
import type { LoggerService } from '../../../services/interfaces/LoggerService.js';

export async function sendDiscordTypingIndicator(channel: Message['channel'], logger: LoggerService): Promise<void> {
  try {
    if (channel.isSendable()) await channel.sendTyping();
  } catch {
    logger.debug('[DiscordBot] Typing indicator unavailable');
  }
}
