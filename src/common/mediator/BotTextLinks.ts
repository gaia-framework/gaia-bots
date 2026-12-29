export interface BotTextLink {
  readonly start: number;
  readonly end: number;
  readonly url: string;
}

/** Text ranges only: preserve the original answer and keep complete links together. */
export function botTextLinks(text: string, maximumLinkLength = 4096): BotTextLink[] {
  const labels = indexLabels(text);
  const links: BotTextLink[] = [];

  let position = 0;

  while (position < text.length) {
    const markdown = markdownLink(text, position, labels.get(position), maximumLinkLength)
      ?? angleAutolink(text, position, maximumLinkLength);

    if (markdown) {
      links.push(markdown);
      position = markdown.end;
    } else if (isProtocolAt(text, position)) {
      const end = plainUrlEnd(text, position);

      links.push({ start: position, end, url: text.slice(position, end) });
      position = end;
    } else {
      position++;
    }
  }

  return links;
}

function angleAutolink(text: string, start: number, maximumLength: number): BotTextLink | undefined {
  if (text[start] !== '<') return undefined;

  const destination = /^https?:\/\/[^\s<>]+>/i.exec(text.slice(start + 1, start + maximumLength))?.[0];

  return destination ? { start, end: start + destination.length + 1, url: destination.slice(0, -1) } : undefined;
}

function markdownLink(text: string, start: number, labelEnd: number | undefined, maximumLength: number): BotTextLink | undefined {
  if (labelEnd === undefined || text[labelEnd + 1] !== '(') return undefined;

  const destinationStart = labelEnd + 2
    + (/^\s*/.exec(text.slice(labelEnd + 2, start + maximumLength))?.[0].length ?? 0);
  const angleDestination = text[destinationStart] === '<';
  const urlStart = destinationStart + (angleDestination ? 1 : 0);

  if (urlStart - start >= maximumLength || !isProtocolAt(text, urlStart)) return undefined;

  const closing = markdownEnd(text, start + maximumLength, destinationStart);

  if (closing === -1) return undefined;

  const destinationPattern = angleDestination ? /^(?:\\.|[^\s>])*/ : /^(?:\\.|[^\s])*/;
  const destination = destinationPattern.exec(text.slice(urlStart, closing))?.[0] ?? '';

  return { start, end: closing + 1, url: destination.replace(/\\([\u0021-\u002f\u003a-\u0040\u005b-\u0060\u007b-\u007e])/g, '$1') };
}

function isProtocolAt(text: string, start: number): boolean {
  return (text[start] === 'h' || text[start] === 'H') && /^https?:\/\//i.test(text.slice(start, start + 8));
}

function indexLabels(text: string): Map<number, number> {
  const pairs = new Map<number, number>();
  const stack: number[] = [];
  let escaped = false;

  for (let index = 0; index < text.length; index++) {
    const character = text[index];

    if (escaped) escaped = false;
    else if (character === '\\') escaped = true;
    else if (character === '[') stack.push(index);
    else if (character === ']') {
      const start = stack.pop();

      if (start !== undefined) pairs.set(start, index);
    }
  }

  return pairs;
}

function markdownEnd(text: string, maximumEnd: number, destinationStart: number): number {
  let depth = 1;
  let quote: string | undefined;
  let angle = text[destinationStart] === '<';
  let escaped = false;

  for (let index = destinationStart; index < Math.min(text.length, maximumEnd); index++) {
    const character = text[index];

    if (escaped) escaped = false;
    else if (character === '\\') escaped = true;
    else if (angle) angle = character !== '>';
    else if (quote) {
      if (character === quote) quote = undefined;
    } else if ((character === '"' || character === "'") && /\s/.test(text[index - 1])) quote = character;
    else if (character === '(') depth++;
    else if (character === ')' && --depth === 0) return index;
  }

  return -1;
}

function plainUrlEnd(text: string, start: number): number {
  let end = start;
  const openings: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' };
  const balances = new Map<string, number>([[')', 0], [']', 0], ['}', 0]]);

  while (end < text.length && !/[\s<>]/.test(text[end])) {
    const character = text[end++];
    const closing = openings[character];

    if (closing) balances.set(closing, balances.get(closing)! + 1);
    else if (balances.has(character)) balances.set(character, balances.get(character)! - 1);
  }

  while (end > start) {
    const character = text[end - 1];

    if (/[.,:;!?'"]/.test(character)) end--;
    else if ((balances.get(character) ?? 0) < 0) {
      balances.set(character, balances.get(character)! + 1);
      end--;
    } else break;
  }

  return end;
}
