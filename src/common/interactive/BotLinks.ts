export function conversationUrl(baseUrl: string, conversationId: string): string | undefined {
  if (!baseUrl.trim()) return undefined;

  try {
    const url = new URL(baseUrl);

    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
      return undefined;

    url.pathname = `${url.pathname.replace(/\/$/, '')}/conversations/${encodeURIComponent(conversationId)}`;
    url.search = '';
    url.hash = '';

    return url.toString();
  } catch {
    return undefined;
  }
}
