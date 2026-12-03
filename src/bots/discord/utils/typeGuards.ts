import { InteractionHandlerContext, MessageHandlerContext } from "../../../common/handlers/index.js";
import { DiscordInteractionHandlerContext } from "../handlers/contexts/DiscordInteractionHandlerContext.js";
import { DiscordMessageHandlerContext } from "../handlers/contexts/DiscordMessageHandlerContext.js";

export function isInteractionContext(
  context: InteractionHandlerContext | MessageHandlerContext
): context is DiscordInteractionHandlerContext {
  return 'interaction' in context;
}

export function isMessageContext(
  context: InteractionHandlerContext | MessageHandlerContext
): context is DiscordMessageHandlerContext {
  return 'message' in context;
}