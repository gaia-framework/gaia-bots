import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeBotOutput } from '../../../src/common/mediator/BotOutput.js';
import { botTextLinks } from '../../../src/common/mediator/BotTextLinks.js';
import { sendBotDeliveryText } from '../../../src/services/BotDeliveryText.js';
import { missingBotSourceReferences } from '../../../src/common/mediator/BotWebSources.js';

const mdnUrl = 'https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Array/map';
const mdnSearch = { url: mdnUrl, title: 'Array.prototype.map() - JavaScript | MDN', observedKind: 'search_result', citedInAnswer: true };
const mdnOpened = { url: `${mdnUrl}#description`, observedKind: 'extracted_page', citedInAnswer: false };

test('link ranges preserve adjacent formats, repeated links and surrounding punctuation', () => {
  const markdown = '[one](https://example.com/a)';
  const angle = '<https://example.com/b>';
  const plain = 'https://example.com/a';
  const text = `📎 ${markdown}${angle} ${plain}, ${plain}.`;

  assert.deepEqual(botTextLinks(text).map(({ start, end, url }) => [text.slice(start, end), url]), [
    [markdown, plain], [angle, 'https://example.com/b'], [plain, plain], [plain, plain],
  ]);
});

test('optional site icons leave text-platform references unchanged and never become image attachments', () => {
  const entries = Array.from({ length: 20 }, (_, index) => ({
    ...mdnSearch, url: `https://example.com/page-${index}`, title: `Source ${index + 1}`,
    observedKind: index < 10 ? 'extracted_page' : 'search_result',
  }));
  const content = [{ type: 'text', text: 'Saved answer' }];
  const expected = normalizeBotOutput({ content, webSources: { version: 1, entries } });
  const withIcons = entries.map((source, index) => ({
    ...source,
    faviconUrl: index % 3 === 0 ? 'https://icons.example.com/favicon.png?v=3'
      : index % 3 === 1 ? undefined : 'https://localhost/private-icon',
  }));

  const output = normalizeBotOutput({ content, webSources: { version: 1, entries: withIcons } });

  assert.deepEqual(output, expected);
  assert(output.every(part => part.type === 'text'));
  assert(!JSON.stringify(output).includes('icons.example.com'));
  assert(!JSON.stringify(output).includes('localhost'));
});

for (const entries of [[mdnSearch, mdnOpened], [mdnOpened, mdnSearch]]) {
  test(`source pages combine recorded title, opening and citation (${entries[0].observedKind} first)`, () => {
    const before = structuredClone(entries);

    assert.equal(missingBotSourceReferences({ version: 1, entries }, 'Answer'),
      `Sources:\n[1] ${mdnSearch.title} · Opened\n${mdnOpened.url}`);
    assert.deepEqual(entries, before);
    assert.equal(missingBotSourceReferences({ version: 1, entries }, `[Read MDN](${mdnUrl}#parameters)`), undefined);
  });
}

test('grouped references prefer a later descriptive opened title over placeholders', () => {
  const entries = [mdnOpened, mdnSearch, { ...mdnOpened, title: '  Array map\nreference  ' }];

  assert.equal(missingBotSourceReferences({ version: 1, entries }, 'Answer'),
    `Sources:\n[1] Array map reference · Opened\n${mdnOpened.url}`);

  for (const title of ['', '  ', 'developer.mozilla.org', 'DEVELOPER.MOZILLA.ORG', mdnOpened.url,
    `${mdnUrl.replace('developer.mozilla.org', 'DEVELOPER.MOZILLA.ORG:443')}#placeholder`, 'https://other.example/page']) {
    assert.equal(missingBotSourceReferences({ version: 1, entries: [mdnSearch, { ...mdnOpened, title }] }, 'Answer'),
      `Sources:\n[1] ${mdnSearch.title} · Opened\n${mdnOpened.url}`);
  }
});

test('source references normalize host and default port without merging distinct queries, paths or protocols', () => {
  const entries = [
    { ...mdnSearch, url: 'HTTPS://DEVELOPER.MOZILLA.ORG:443/page#one' },
    { ...mdnOpened, url: 'https://developer.mozilla.org/page#two' },
    ...['https://developer.mozilla.org/page?q=1', 'https://developer.mozilla.org/page?q=2',
      'https://developer.mozilla.org/page/', 'http://developer.mozilla.org/page']
      .map(url => ({ url, observedKind: 'search_result', citedInAnswer: true })),
  ];
  const text = missingBotSourceReferences({ version: 1, entries }, 'Answer');

  assert.equal(text?.split('\n').filter(line => /^\[\d+\]/.test(line)).length, 5);
  assert(text?.includes(`[1] ${mdnSearch.title} · Opened\nhttps://developer.mozilla.org/page#two`));
  assert(text?.includes('[2] developer.mozilla.org · Search result\nhttps://developer.mozilla.org/page?q=1'));
});

test('source titles stay bounded and single-line without claiming unknown pages were opened', () => {
  const entries = [{ ...mdnSearch, title: `\u0000 ${'a'.repeat(350)}\nInjected heading`, observedKind: 'unknown' }];

  assert.equal(missingBotSourceReferences({ version: 1, entries }, 'Answer'),
    `Sources:\n[1] ${'a'.repeat(300)}\n${mdnUrl}`);
});

test('bounded source titles retain complete Unicode characters', () => {
  const title = `${'a'.repeat(299)}😀`;
  const text = missingBotSourceReferences({ version: 1, entries: [{ ...mdnSearch, title: `${title}truncated` }] }, 'Answer');

  assert.equal(text, `Sources:\n[1] ${title} · Search result\n${mdnUrl}`);
  assert.equal(Buffer.from(text!).toString(), text);
});

test('canonical sources survive projection without repeating existing Markdown links', () => {
  const content = [{ type: 'text', text: '[Read this](https://example.com/a)' }];
  const source = { url: 'https://example.com/a', citedInAnswer: true };

  assert.deepEqual(normalizeBotOutput({ content, webSources: { version: 1, entries: [source] } }), content);
  assert.deepEqual(normalizeBotOutput({
    content: [{ type: 'text', text: 'Answer' }],
    webSources: { version: 1, entries: [source, source, { url: 'https://example.com/unused', citedInAnswer: false }] }
  }), [
    { type: 'text', text: 'Answer' }, { type: 'text', text: 'Sources:\n[1] https://example.com/a' },
  ]);
});

test('unrecognized metadata and malicious sources leave ordinary output readable', () => {
  const content = [{ type: 'text', text: 'Answer' }];
  const entries = ['javascript:alert(1)', 'https://user:password@example.com/', 'https://example.com/\nprivate',
    'https://example.com/\tprivate', ' https://example.com/', 'broken'].map(url => ({ url, citedInAnswer: true }));

  assert.deepEqual(normalizeBotOutput({ content, webSources: { version: 1, entries } }), content);
  assert.deepEqual(normalizeBotOutput({ content, webSources: { version: 2, entries: [{ url: 'https://example.com/', citedInAnswer: true }] } }), content);
});

test('canonical URL normalization does not repeat an existing Unicode, escaped, or fragment citation', () => {
  const content = [{ type: 'text', text: '[Read](HTTPS://EXAMPLE.COM/世界#section) [More](https://example.org/a_\\(b\\))' }];
  const entries = [
    { url: 'https://example.com/%E4%B8%96%E7%95%8C', citedInAnswer: true },
    { url: 'https://example.org/a_(b)', citedInAnswer: true },
  ];

  assert.deepEqual(normalizeBotOutput({ content, webSources: { version: 1, entries } }), content);
});

test('a different URL with a shared prefix does not suppress a missing source reference', () => {
  const content = [{ type: 'text', text: '[Other](https://example.com/article-other)' }];
  const entries = [{ url: 'https://example.com/article', citedInAnswer: true }];

  assert.deepEqual(normalizeBotOutput({ content, webSources: { version: 1, entries } }), [
    ...content, { type: 'text', text: 'Sources:\n[1] https://example.com/article' },
  ]);
});

test('Markdown destinations unescape every escapable ASCII punctuation character', () => {
  for (let code = 33; code <= 126; code++) {
    const punctuation = String.fromCharCode(code);

    if (!/[!-/:-@[-`{-~]/.test(punctuation)) continue;

    assert.equal(botTextLinks(`[Read](https://example.com/a\\${punctuation}b)`)[0]?.url,
      `https://example.com/a${punctuation}b`, punctuation);
  }

  const content = [{ type: 'text', text: '[Read](https://example.com/a\\_b)' }];

  assert.deepEqual(normalizeBotOutput({
    content,
    webSources: { version: 1, entries: [{ url: 'https://example.com/a_b', citedInAnswer: true }] }
  }), content);
});

test('bare source URLs exclude prose punctuation and preserve balanced delimiters', () => {
  for (const [text, url] of [
    ['See (https://example.com/source).', 'https://example.com/source'],
    ['See https://example.com/source.', 'https://example.com/source'],
    ['See [https://example.com/source]!', 'https://example.com/source'],
    ['See (https://example.com/source(foo)).', 'https://example.com/source(foo)'],
  ]) {
    const content = [{ type: 'text', text }];

    assert.deepEqual(normalizeBotOutput({
      content,
      webSources: { version: 1, entries: [{ url, citedInAnswer: true }] }
    }), content);
  }
});

test('missing source footers deduplicate fragment variants using the same citation identity', () => {
  assert.deepEqual(normalizeBotOutput({
    content: [{ type: 'text', text: 'Answer' }],
    webSources: {
      version: 1, entries: [
        { url: 'https://example.com/page#one', citedInAnswer: true },
        { url: 'https://example.com/page#two', citedInAnswer: true },
      ]
    }
  }), [
    { type: 'text', text: 'Answer' }, { type: 'text', text: 'Sources:\n[1] https://example.com/page#one' },
  ]);
});

for (const limit of [1800, 2000, 4000, 4096]) {
  test(`autolink opening and closing delimiters stay intact at ${limit} units`, async () => {
    for (const citation of ['<https://example.com/source>', '<https://example.com/path.>']) {
      assert.deepEqual(botTextLinks(citation), [{ start: 0, end: citation.length, url: citation.slice(1, -1) }]);

      for (const prefixLength of [limit - 1, limit - citation.length + 1]) {
        for (const preferLines of [false, true]) {
          const text = `${'x'.repeat(prefixLength)}${citation} after`;
          const chunks: string[] = [];

          await sendBotDeliveryText(text, limit, async chunk => { chunks.push(chunk); }, preferLines);
          assert.equal(chunks.join(''), text);
          assert(chunks.every(chunk => chunk.length <= limit));
          assert(chunks.some(chunk => chunk.includes(citation)), citation);
        }
      }
    }
  });

  test(`separator whitespace cannot block a full ${limit}-unit citation`, async () => {
    const start = '[Source](https://example.com/';
    const citation = `${start}${'q'.repeat(limit - start.length - 1)})`;
    const earlier = '[Earlier\nsource](https://example.org/earlier)';
    const paragraphs = ['x'.repeat(limit), 'x'.repeat(limit - 2) + '😀', 'x'.repeat(limit - earlier.length) + earlier];

    for (const separator of ['\n', '\r\n', '\n\n']) {
      for (const preferLines of [false, true]) for (const paragraph of paragraphs) {
        const text = `${paragraph}${separator}${citation}`;
        const chunks: string[] = [];

        await sendBotDeliveryText(text, limit, async chunk => {
          if (!chunk.trim()) throw { status: 400 };

          chunks.push(chunk);
        }, preferLines);
        assert.equal(chunks.join(''), text);
        assert(chunks.every(chunk => chunk.length <= limit && Buffer.from(chunk).toString() === chunk));
        assert(chunks.some(chunk => chunk === citation));

        if (paragraph.endsWith(earlier)) assert(chunks.some(chunk => chunk.includes(earlier)));
      }
    }
  });

  test(`ordinary and scheduled citations stay intact at ${limit} character boundaries`, async () => {
    for (const citation of ['[Source](https://example.com/evidence?q=1&lang=en)', 'https://example.com/evidence?q=1&lang=en']) {
      const text = `${'a'.repeat(limit - 10)} ${citation}\nAfter the source.`;
      const chunks: string[] = [];

      await sendBotDeliveryText(text, limit, async chunk => { chunks.push(chunk); });

      assert.equal(chunks.join(''), text);
      assert(chunks.some(chunk => chunk.includes(citation)));
      assert(chunks.every(chunk => chunk.length <= limit));
    }
  });

  test(`titled, nested, angle, and adjacent Markdown links stay intact at ${limit} units`, async () => {
    const adjacent = Array.from({ length: Math.ceil(limit / 100) + 2 }, (_, index) =>
      `[Source ${index}](https://example.com/${index}/${'a'.repeat(70)})`);
    const samples = [
      ['[Source](https://example.com/evidence "A title (with unmatched punctuation")'],
      ['[Nested [label]](https://example.com/a_(b))'],
      ['[https://label.example.com/](https://example.com/destination)'],
      ['[Source\nlabel](https://example.com/destination)'],
      ['[Source]( https://example.com/destination)'],
      ['[Source](\nhttps://example.com/destination)'],
      ['[Angle]( \n<https://example.com/a_(b> "A title")'],
      ['[Angle](<https://example.com/a_(b> "A title")'],
      adjacent,
    ];

    for (const citations of samples) for (const preferLines of [false, true]) {
      const text = `${'a'.repeat(limit - 11)}😀 ${citations.join('')}\nAfter the source.`;
      const chunks: string[] = [];

      await sendBotDeliveryText(text, limit, async chunk => { chunks.push(chunk); }, preferLines);

      assert.equal(chunks.join(''), text);
      assert(chunks.every(chunk => chunk.length <= limit && Buffer.from(chunk).toString() === chunk));

      for (const citation of citations) assert(chunks.some(chunk => chunk.includes(citation)), citation);
    }

    const multiline = '[Source\nlabel](https://example.com/destination)';
    const text = `${multiline}${'a'.repeat(limit)}`;
    const chunks: string[] = [];

    await sendBotDeliveryText(text, limit, async chunk => { chunks.push(chunk); }, true);
    assert.equal(chunks.join(''), text);
    assert(chunks.every(chunk => chunk.length <= limit));
    assert(chunks.some(chunk => chunk.includes(multiline)));
  });
}
