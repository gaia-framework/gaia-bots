import { missingBotSourceReferences } from './BotWebSources.js';

export type BotOutput = { type: 'text'; text: string } | { type: 'image'; url: string };

/** Normalize Run content and the older command envelopes at the transport boundary. */
export function normalizeBotOutput(value: unknown): BotOutput[] {
  if (typeof value === 'string') return value ? [{ type: 'text', text: value }] : [];

  if (Array.isArray(value)) return value.flatMap(normalizeBotOutput);

  if (!value || typeof value !== 'object') return [];

  const item = value as Record<string, unknown>;

  if ((item.type === 'array' || item.type === undefined) && Array.isArray(item.content)) {
    const content = normalizeBotOutput(item.content);
    const answer = content.map(part => part.type === 'text' ? part.text : part.url).join('\n');
    const references = missingBotSourceReferences(item.webSources, answer);

    return references ? [...content, { type: 'text', text: references }] : content;
  }

  if (item.type === 'text') {
    const text = typeof item.message === 'string' ? item.message
      : typeof item.text === 'string' ? item.text
        : item.text && typeof item.text === 'object' && 'value' in item.text ? item.text.value : undefined;

    return typeof text === 'string' && text ? [{ type: 'text', text }] : [];
  }

  if (item.type === 'image') {
    const message = item.message;
    const images = Array.isArray(message) ? message
      : message && typeof message === 'object' && 'images' in message && Array.isArray(message.images) ? message.images
        : [item.url ?? message];

    return images.filter((url): url is string => typeof url === 'string').map(url => ({ type: 'image', url }));
  }

  return [];
}
