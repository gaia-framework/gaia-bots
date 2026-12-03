import { Command } from "../../../../common/commands/index.js";
import { DiscordInteractionHandlerContext } from "../../handlers/contexts/DiscordInteractionHandlerContext.js";

/**
 * Represents a command that handles Discord interactions.
 * Commands receive the authenticated GAIA user and Discord interaction through
 * `DiscordInteractionHandlerContext`.
 *
 * @extends Command<DiscordInteractionHandlerContext>
 */
export interface DiscordInteractionCommand extends Command<DiscordInteractionHandlerContext> {
  prefix: string;
  execute(context: DiscordInteractionHandlerContext): Promise<unknown>;
}
