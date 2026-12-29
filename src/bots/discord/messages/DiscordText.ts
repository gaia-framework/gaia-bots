import { botTextLinks } from '../../../common/mediator/BotTextLinks.js';
import { sendBotDeliveryText } from '../../../services/BotDeliveryText.js';

/** Discord leaves URL-as-label masks literal; present exact redundant masks as autolinks. */
export function discordText(text: string): string {
  const literals = codeRanges(text);
  let literalIndex = 0;
  let offset = 0;
  let result = '';

  for (const link of botTextLinks(text)) {
    while (literalIndex < literals.length && literals[literalIndex].end <= link.start) literalIndex++;

    const literal = literals[literalIndex];

    if (literal && literal.start < link.end) continue;
    if (text[link.start - 1] === '!' || /[\s<>`\\]/.test(link.url)) continue;

    const mask = text.slice(link.start, link.end);

    if (mask !== `[${link.url}](${link.url})` && mask !== `[${link.url}](<${link.url}>)`) continue;

    result += text.slice(offset, link.start) + `<${link.url}>`;
    offset = link.end;
  }

  return result + text.slice(offset);
}

/** Format the complete Discord text once, before shared link-aware UTF-16 chunking. */
export function sendDiscordText(
  text: string,
  maxLength: number,
  send: (chunk: string) => Promise<unknown>,
): Promise<void> {
  return sendBotDeliveryText(discordText(text), maxLength, send);
}

/** Protect literal code. BotTextLinks handles link syntax. */
function codeRanges(text: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];

  for (let position = 0; position < text.length;) {
    const indented = indentedLineBounds(text, position);

    if (indented) {
      ranges.push({ start: position, end: indented.end });
      position = indented.next;
      continue;
    }

    const marker = text[position];

    if (marker !== '`' && marker !== '~') {
      position += marker === '\\' ? 2 : 1;
      continue;
    }

    const start = position;

    while (text[position] === marker) position++;

    const end = codeEnd(text, start, position);

    if (end !== undefined) {
      ranges.push({ start, end });
      position = end;
    }
  }

  return ranges;
}

function indentedLineBounds(text: string, position: number): { end: number; next: number } | undefined {
  if (position > 0 && text[position - 1] !== '\n') return undefined;
  if (!/^(?: {4}| {0,3}\t)/.test(text.slice(position))) return undefined;

  const newline = text.indexOf('\n', position);

  return newline === -1
    ? { end: text.length, next: text.length }
    : { end: newline, next: newline + 1 };
}

function codeEnd(text: string, start: number, position: number): number | undefined {
  const marker = text[start];
  const length = position - start;
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;

  if (length >= 3 && /^[ \t]{0,3}$/.test(text.slice(lineStart, start))) {
    const lineEnd = text.indexOf('\n', position);

    if (lineEnd === -1) return text.length;

    const closing = new RegExp(String.raw`^[ \t]{0,3}${marker}{${length},}[ \t]*\r?$`, 'gm');

    closing.lastIndex = lineEnd + 1;

    const match = closing.exec(text);

    return match ? match.index + match[0].length : text.length;
  }

  if (marker !== '`') return undefined;

  const delimiter = marker.repeat(length);
  let end = text.indexOf(delimiter, position);

  while (end !== -1 && (text[end - 1] === marker || text[end + length] === marker)) {
    end = text.indexOf(delimiter, end + length);
  }

  return end === -1 ? undefined : end + length;
}
