import assert from 'node:assert/strict';
import test from 'node:test';
import { captureResponder, interactiveFixture } from './fixtures/InteractiveBotFixture.js';

const sources = { version: 1, entries: [{
  sourceRef: 'search', toolInvocationId: 'search-invocation', url: 'https://example.com/source#summary', title: 'Example source',
  faviconUrl: 'https://example.com/favicon.ico',
  observedKind: 'search_result', observedAt: '2026-10-20T00:00:00.000Z', citedInAnswer: true,
}, {
  sourceRef: 'capture', toolInvocationId: 'invocation', url: 'https://example.com/source',
  faviconUrl: 'https://example.com/site-icon.png?v=3',
  observedKind: 'extracted_page', observedAt: '2026-10-20T00:00:00.000Z', citedInAnswer: false,
}] };
const reference = { source: 'discord', sourceConversationId: 'scope-one' };

for (const mode of ['complete', 'interrupted'] as const) {
  test(`${mode} interaction delivers the saved source projection once`, async t => {
    const fixture = await interactiveFixture(t, mode, {
      resultContent: [{ type: 'text', text: 'Saved answer' }], resultWebSources: sources,
    });
    const capture = captureResponder(true);

    await fixture.service.context(fixture.session, reference, capture.responder).chat('Prompt');

    assert.deepEqual(capture.delivered, [[
      { type: 'text', text: 'Saved answer' },
      { type: 'text', text: 'Sources:\n[1] Example source · Opened\nhttps://example.com/source' },
    ]]);
    assert.equal(fixture.requests.filter(request => request.method === 'POST' && request.path.endsWith('/runs')).length, 1);
  });
}

test('cancelled reconnect retains recovered source metadata when the result endpoint is unavailable', async t => {
  const fixture = await interactiveFixture(t, 'interrupted', {
    cancelOnRecovery: true, recoveryText: 'Recovered answer', recoveryWebSources: sources, failResult: true,
  });
  const capture = captureResponder(true);

  await fixture.service.context(fixture.session, reference, capture.responder).chat('Prompt');

  assert.deepEqual(capture.delivered, [[
    { type: 'text', text: 'Recovered answer' },
    { type: 'text', text: 'Sources:\n[1] Example source · Opened\nhttps://example.com/source' },
  ]]);
  assert.equal(fixture.requests.filter(request => request.method === 'POST' && request.path.endsWith('/runs')).length, 1);
});
