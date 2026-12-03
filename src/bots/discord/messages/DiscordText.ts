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

/** Protect literal code; link syntax remains owned by BotTextLinks. */
function codeRanges(text: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];

  for (let position = 0; position < text.length;) {
    if ((position === 0 || text[position - 1] === '\n') && /^(?: {4}| {0,3}\t)/.test(text.slice(position))) {
      const lineEnd = text.indexOf('\n', position);
      const end = lineEnd === -1 ? text.length : lineEnd;

      ranges.push({ start: position, end });
      position = lineEnd === -1 ? text.length : lineEnd + 1;
      continue;
    }
    if (text[position] === '\\') {
      position += 2;
      continue;
    }

    const marker = text[position];

    if (marker !== '`' && marker !== '~') {
      position++;
      continue;
    }

    const start = position;

    while (text[position] === marker) position++;

    const length = position - start;
    const lineStart = text.lastIndexOf('\n', start - 1) + 1;
    const fence = length >= 3 && /^[ \t]{0,3}$/.test(text.slice(lineStart, start));

    if (fence) {
      const closing = new RegExp('^[ \\t]{0,3}' + marker + '{' + length + ',}[ \\t]*\\r?$', 'gm');
      const lineEnd = text.indexOf('\n', position);

      closing.lastIndex = lineEnd === -1 ? text.length : lineEnd + 1;

      const match = lineEnd === -1 ? null : closing.exec(text);

      position = match ? match.index + match[0].length : text.length;
      ranges.push({ start, end: position });
    } else if (marker === '`') {
      const delimiter = marker.repeat(length);
      let end = text.indexOf(delimiter, position);

      while (end !== -1 && (text[end - 1] === marker || text[end + length] === marker)) {
        end = text.indexOf(delimiter, end + length);
      }

      if (end !== -1) {
        position = end + length;
        ranges.push({ start, end: position });
      }
    }
  }

  return ranges;
}
