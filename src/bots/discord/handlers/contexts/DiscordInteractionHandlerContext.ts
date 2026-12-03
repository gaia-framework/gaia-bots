import { Interaction } from "discord.js";
import { InteractionHandlerContext } from "../../../../common/handlers/index.js";

export interface DiscordInteractionHandlerContext extends InteractionHandlerContext {
  interaction: Interaction;
  userId: string;
}