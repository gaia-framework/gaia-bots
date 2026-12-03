import { Command } from "../../../../common/commands/index.js";
import { TelegramCommandContext } from "../contexts/TelegramCommandContext.js";

/**
 * Represents a command that can be executed within the context of a Telegram bot.
 *
 * @extends Command<TelegramCommandContext>
 */
export interface TelegramCommand extends Command<TelegramCommandContext> {
  prefix: string;
  aliases?: string[];
  description?: string;
  execute(context: TelegramCommandContext): Promise<unknown>;
}
