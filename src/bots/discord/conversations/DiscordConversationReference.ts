import type { ExternalConversationReference } from "../../../services/ConversationService.js";

const DEFAULT_DISCORD_CONVERSATION_TITLE = "Conversation from discord";

export function createDiscordConversationReference(
  channelId: string,
  threadName?: string | null,
): ExternalConversationReference {
  const normalizedChannelId = channelId.trim();
  if (!normalizedChannelId) {
    throw new Error("Discord channel ID is required");
  }

  const normalizedThreadName = threadName?.trim();

  return Object.freeze({
    source: "discord",
    sourceConversationId: normalizedChannelId,
    title: normalizedThreadName
      ? `Discord thread: ${normalizedThreadName}`
      : DEFAULT_DISCORD_CONVERSATION_TITLE,
  });
}
