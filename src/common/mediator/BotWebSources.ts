import { botTextLinks } from './BotTextLinks.js';

interface SourcePage {
  readonly url: URL;
  readonly title?: string;
  readonly observedKind?: 'search_result' | 'extracted_page';
  readonly cited: boolean;
}

/** Preserve recorded cited references when a canonical answer omits their URL text. */
export function missingBotSourceReferences(metadata: unknown, answer: string): string | undefined {
  if (!metadata || typeof metadata !== 'object') return undefined;

  const sources = metadata as { version?: unknown; entries?: unknown };

  if (sources.version !== 1 || !Array.isArray(sources.entries)) return undefined;

  const present = new Set(botTextLinks(answer).flatMap(link => {
    const url = safeSourceUrl(link.url);

    return url ? [citationIdentity(url)] : [];
  }));
  const pages = groupSourcePages(sources.entries).filter(page => page.cited && !present.has(citationIdentity(page.url)));

  return pages.length ? `Sources:\n${pages.map((page, index) => formatSourcePage(page, index)).join('\n')}` : undefined;
}

function groupSourcePages(entries: unknown[]): SourcePage[] {
  const pages = new Map<string, SourcePage[]>();

  for (const entry of entries.slice(0, 100)) {
    const page = sourcePage(entry);

    if (!page) continue;

    const identity = citationIdentity(page.url);
    const group = pages.get(identity);

    if (group) group.push(page);
    else pages.set(identity, [page]);
  }

  return [...pages.values()].map(group => {
    const opened = group.find(page => page.observedKind === 'extracted_page');
    const titled = group.filter(page => page.title);
    const title = titled.find(page => page.observedKind === 'extracted_page')?.title ?? titled[0]?.title;

    return { ...(opened ?? group[0]), title, cited: group.some(page => page.cited) };
  });
}

function sourcePage(value: unknown): SourcePage | undefined {
  if (!value || typeof value !== 'object') return undefined;

  const entry = value as Record<string, unknown>;

  if (typeof entry.url !== 'string' || entry.url.length > 2048) return undefined;

  const url = safeSourceUrl(entry.url);

  if (!url) return undefined;

  const observedKind = entry.observedKind === 'search_result' || entry.observedKind === 'extracted_page' ? entry.observedKind : undefined;

  return { url, title: descriptiveSourceTitle(entry.title, url), observedKind, cited: entry.citedInAnswer === true };
}

function descriptiveSourceTitle(value: unknown, url: URL): string | undefined {
  if (typeof value !== 'string') return undefined;

  const title = Array.from(value.replace(/[\u0000-\u0020\u007f]+/g, ' ').trim()).slice(0, 300).join('');

  if (!title || title.toLowerCase() === url.hostname.toLowerCase() || title.toLowerCase() === url.host.toLowerCase()) return undefined;

  return safeSourceUrl(title) ? undefined : title;
}

function formatSourcePage(page: SourcePage, index: number): string {
  let status: string | undefined;

  if (page.observedKind === 'extracted_page') status = 'Opened';
  else if (page.observedKind === 'search_result') status = 'Search result';

  const label = page.title ?? (status ? page.url.hostname : undefined);
  const prefix = `[${index + 1}] `;

  if (!label) return prefix + page.url.href;

  const suffix = status ? ` · ${status}` : '';

  return `${prefix}${label}${suffix}\n${page.url.href}`;
}

function safeSourceUrl(value: string): URL | undefined {
  if (/[\u0000-\u0020\u007f]/.test(value)) return undefined;

  try {
    const url = new URL(value);

    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : undefined;
  } catch {
    // Unknown or malformed metadata must not affect ordinary answer delivery.
    return undefined;
  }
}

function citationIdentity(url: URL): string {
  const identity = new URL(url);

  identity.hash = '';

  return identity.href;
}
