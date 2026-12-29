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

  if (item.type === 'text') return textOutput(item);
  if (item.type === 'image') return imageOutput(item);

  return [];
}

function textOutput(item: Record<string, unknown>): BotOutput[] {
  const text = typeof item.message === 'string' ? item.message : item.text;
  const value = text && typeof text === 'object' && 'value' in text ? text.value : text;

  return typeof value === 'string' && value ? [{ type: 'text', text: value }] : [];
}

function imageOutput(item: Record<string, unknown>): BotOutput[] {
  const message = item.message;
  let images: unknown[];

  if (Array.isArray(message)) images = message;
  else if (message && typeof message === 'object' && 'images' in message && Array.isArray(message.images)) {
    images = message.images;
  } else {
    images = [item.url ?? message];
  }

  return images.filter((url): url is string => typeof url === 'string').map(url => ({ type: 'image', url }));
}
