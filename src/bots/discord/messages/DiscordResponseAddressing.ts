import type { MessageReplyOptions } from "discord.js";

export function createDiscordGuildResponsePayload(
  content: string,
): MessageReplyOptions {
  return {
    content,
    allowedMentions: {
      parse: [],
      repliedUser: false,
    },
  };
}
