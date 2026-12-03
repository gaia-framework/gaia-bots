import { Command } from "../../../../common/commands/index.js";
import { DiscordCommandContext } from "../contexts/DiscordCommandContext.js";

/**
 * Represents a Discord command that can be executed.
 * @template Message The type of message used by the Discord.js library.
 */
export interface DiscordMessageCommand extends Command<DiscordCommandContext> {
  prefix: string;
  execute(context: DiscordCommandContext): Promise<unknown>;
}
