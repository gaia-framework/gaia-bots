import { BotDeliveryFailure, classifyPlatformDeliveryFailure } from './BotDeliveryClient.js';
import { botTextLinks, type BotTextLink } from '../common/mediator/BotTextLinks.js';

export function botDeliveryFailureMessage(error: unknown): string | undefined {
  if (!(error instanceof BotDeliveryFailure) || error.outcome !== 'unknown') return undefined;

  return 'GAIA could not deliver the complete response. Check the conversation in GAIA before retrying.';
}

/** Send in order; once any chunk is accepted, retrying the delivery could duplicate it. */
export async function sendBotDeliveryText(
  text: string,
  maxLength: number,
  send: (chunk: string) => Promise<unknown>,
  preferLineBreaks = false,
): Promise<void> {
  if (!Number.isInteger(maxLength) || maxLength < 2) throw new Error('Invalid message limit');

  const links = botTextLinks(text, maxLength);
  let linkIndex = 0;
  let offset = 0;

  while (offset < text.length) {
    const boundary = nextChunk(text, offset, maxLength, preferLineBreaks, links, linkIndex);
    const { end } = boundary;

    linkIndex = boundary.linkIndex;

    try {
      await send(text.slice(offset, end));
    } catch (error) {
      if (offset > 0) throw new BotDeliveryFailure('platform_partial_delivery', false, 'unknown');
      if (error instanceof BotDeliveryFailure) throw error;

      throw classifyPlatformDeliveryFailure(error);
    }

    offset = end;
  }
}

function nextChunk(
  text: string, offset: number, maxLength: number, preferLineBreaks: boolean,
  links: readonly BotTextLink[], linkIndex: number,
) {
  let end = Math.min(offset + maxLength, text.length);

  if (preferLineBreaks && end < text.length) {
    const lineEnd = text.lastIndexOf('\n', end - 1) + 1;

    if (lineEnd > offset) end = lineEnd;
  }

  const adjusted = fitLink(links, linkIndex, offset, end, maxLength);

  end = adjusted.end;
  linkIndex = adjusted.linkIndex;

  end = retainSeparatorWithText(text, offset, end, maxLength, links, linkIndex);

  while (linkIndex > 0 && links[linkIndex - 1].end > end) linkIndex--;

  // Keep UTF-16 surrogate pairs intact at a platform message boundary.
  if (
    end < text.length &&
    /[\uD800-\uDBFF]/.test(text[end - 1]) &&
    /[\uDC00-\uDFFF]/.test(text[end])
  )
    end--;

  return { end, linkIndex };
}

function fitLink(
  links: readonly BotTextLink[], linkIndex: number, offset: number, end: number, maxLength: number,
) {
  // Keep a link in one platform message whenever the platform limit permits it.
  while (linkIndex < links.length && links[linkIndex].end <= end) linkIndex++;

  const crossing = links[linkIndex];

  if (crossing && crossing.start < end && crossing.end - crossing.start <= maxLength
    && crossing.start >= offset) end = crossing.start === offset ? crossing.end : crossing.start;

  while (linkIndex < links.length && links[linkIndex].end <= end) linkIndex++;

  return { end, linkIndex };
}

/** Leave visible text with a separator that cannot fit beside the next link. */
function retainSeparatorWithText(
  text: string, offset: number, end: number, limit: number,
  links: readonly BotTextLink[], linkIndex: number,
): number {
  const next = links[linkIndex];

  if (!next || next.start <= end || next.start - end >= limit || next.end - next.start > limit || next.end - end <= limit
    || !/^\s+$/.test(text.slice(end, next.start))) return end;

  const suffix = /\S\s*$/u.exec(text.slice(offset, end));

  if (suffix?.index === undefined) return end;
  if (next.start - offset <= limit) return next.start;

  let boundary = offset + suffix.index;
  const previous = links[linkIndex - 1];

  if (previous && previous.end > boundary) boundary = previous.start;

  return boundary > offset && next.start - boundary <= limit ? boundary : end;
}
