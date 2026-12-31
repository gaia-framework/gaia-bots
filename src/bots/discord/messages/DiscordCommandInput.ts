export function normalizeDiscordCommandContent(content: string, botUserId: string | undefined): string {
  const normalized = content.trim();
  const mention = /^<@!?(\d+)>(?:\s+|$)/.exec(normalized);

  if (mention && mention[1] === botUserId) {
    return normalized.slice(mention[0].length);
  }

  return normalized;
}
