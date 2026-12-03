export function normalizeDiscordCommandContent(content: string, botUserId: string | undefined): string {
  const normalized = content.trim();
  const mention = normalized.match(/^<@!?(\d+)>(?:\s+|$)/);

  if (mention && mention[1] === botUserId) {
    return normalized.slice(mention[0].length);
  }

  return normalized;
}
