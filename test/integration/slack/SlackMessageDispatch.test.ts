import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { KnownEventFromType } from '@slack/bolt';
import { createSlackMessageFixture } from './fixtures/SlackMessageFixture.js';

type EventType = 'message' | 'app_mention';

function message(type: EventType, threadTs?: string) {
  return {
    type,
    subtype: undefined,
    channel: 'C-fixture',
    channel_type: 'im',
    user: 'U-fixture',
    text: type === 'app_mention' ? '<@BOT> !chat Hello from Slack' : '!chat Hello from Slack',
    ts: '1700000001.000002',
    event_ts: '1700000001.000002',
    ...(threadTs ? { thread_ts: threadTs } : {}),
  } satisfies KnownEventFromType<EventType>;
}

for (const type of ['message', 'app_mention'] as const) {
  for (const threadTs of [undefined, '1700000000.000001']) {
    test(`linked Slack ${type} executes chat through the SDK; threaded=${!!threadTs}`, { timeout: 10_000 }, async t => {
      const fixture = await createSlackMessageFixture(t);

      await fixture.emit(message(type, threadTs));

      const scope = threadTs ? `C-fixture:thread:${threadTs}` : 'C-fixture';
      const exchange = fixture.requests.find(request =>
        request.url.pathname === '/api/v1/auth/external-session-exchanges');
      const conversation = fixture.requests.find(request =>
        request.url.pathname === '/api/v1/conversations');
      const run = fixture.requests.find(request =>
        request.method === 'POST' && request.url.pathname === '/api/v1/runs');

      assert.ok(exchange);
      assert.deepEqual(exchange.body, { provider: 'slack', providerUserId: 'U-fixture' });
      assert.equal(exchange.headers['x-api-key'], 'fixture-bot-service-key');

      assert.ok(conversation);
      assert.equal(conversation.url.searchParams.get('source'), 'slack');
      assert.equal(conversation.url.searchParams.get('sourceConversationId'), scope);

      assert.ok(run);
      assert.deepEqual(run.body, {
        conversationId: `delegated-U-fixture:${scope}`,
        content: [{ type: 'text', text: 'Hello from Slack' }],
      });

      const delegatedRequests = fixture.requests.filter(request =>
        !request.url.pathname.startsWith('/api/v1/auth/'));

      assert.equal(delegatedRequests.length, 4);
      assert.ok(delegatedRequests.every(request =>
        request.headers.authorization === 'Bearer delegated-U-fixture'));
      assert.deepEqual(fixture.userLookups, []);
      assert.deepEqual(fixture.sent, [
        threadTs ? { text: 'Fixture response', thread_ts: threadTs } : 'Fixture response',
      ]);
    });
  }
}

for (const type of ['message', 'app_mention'] as const) {
  test(`unlinked Slack ${type} stays in its thread without executing a Run`, { timeout: 10_000 }, async t => {
    const fixture = await createSlackMessageFixture(t, { linked: false });
    const threadTs = '1700000000.000001';

    await fixture.emit(message(type, threadTs));

    assert.equal(fixture.requests.length, 1);
    assert.equal(fixture.requests[0].url.pathname, '/api/v1/auth/external-session-exchanges');
    assert.deepEqual(fixture.sent, [{
      text: 'Your Slack account is not linked to a GAIA account yet. Send !link in a direct message to this bot to connect your GAIA account, then try again.',
      thread_ts: threadTs,
    }]);
  });
}

test('Slack DM linking dispatches without a delegated session and retains its thread', { timeout: 10_000 }, async t => {
  const fixture = await createSlackMessageFixture(t, { linked: false });
  const threadTs = '1700000000.000001';
  const event = message('message', threadTs);

  event.text = '!link';

  await fixture.emit(event);

  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0].url.pathname, '/api/v1/auth/external-link-tokens');
  assert.equal(fixture.requests[0].headers['x-api-key'], 'fixture-bot-service-key');
  assert.deepEqual(fixture.requests[0].body, {
    provider: 'slack',
    providerUserId: 'U-fixture',
    providerUsername: 'Fixture User',
  });

  assert.equal(fixture.sent.length, 1);

  const reply = fixture.sent[0];

  assert.ok(typeof reply === 'object' && 'text' in reply);
  assert.equal(reply.thread_ts, threadTs);
  assert.match(reply.text ?? '', /https:\/\/gaia\.example\.test\/link\/fixture-only/);
});

for (const failure of ['exchange', 'run'] as const) {
  test(`Slack mention ${failure} failure sends a bounded reply in the original thread`, { timeout: 10_000 }, async t => {
    const fixture = await createSlackMessageFixture(t, { failure });
    const threadTs = '1700000000.000001';

    await fixture.emit(message('app_mention', threadTs));

    assert.deepEqual(fixture.sent, [{
      text: failure === 'exchange'
        ? 'GAIA could not process that request. Please try again.'
        : 'GAIA could not complete that request. Please try again later.',
      thread_ts: threadTs,
    }]);
    assert.equal(
      fixture.requests.some(request => request.url.pathname.endsWith('/result')),
      false,
    );
  });
}

test('Slack mentions keep different users and sibling threads in their own delegated conversations', { timeout: 10_000 }, async t => {
  const fixture = await createSlackMessageFixture(t);

  for (const user of ['U-first', 'U-second']) {
    for (const threadTs of ['1700000000.000001', '1700000000.000002']) {
      await fixture.emit({ ...message('app_mention', threadTs), user });
    }
  }

  const runs = fixture.requests.filter(request =>
    request.method === 'POST' && request.url.pathname === '/api/v1/runs');

  assert.equal(runs.length, 4);
  assert.equal(new Set(runs.map(request => request.body.conversationId)).size, 4);
  assert.deepEqual(
    runs.map(request => request.headers.authorization),
    [
      'Bearer delegated-U-first',
      'Bearer delegated-U-first',
      'Bearer delegated-U-second',
      'Bearer delegated-U-second',
    ],
  );
  assert.deepEqual(
    fixture.sent.map(reply => typeof reply === 'object' && 'thread_ts' in reply ? reply.thread_ts : undefined),
    [
      '1700000000.000001',
      '1700000000.000002',
      '1700000000.000001',
      '1700000000.000002',
    ],
  );
});

test('Slack ignores a mention without a sender before identity lookup or command dispatch', { timeout: 10_000 }, async t => {
  const fixture = await createSlackMessageFixture(t);
  await fixture.emit({
    ...message('app_mention'),
    type: 'app_mention',
    user: undefined,
  });

  assert.deepEqual(fixture.userLookups, []);
  assert.deepEqual(fixture.requests, []);
  assert.deepEqual(fixture.sent, []);
});

test('Slack DM image dispatch retains platform file auth and the delegated Run session', { timeout: 10_000 }, async t => {
  const fixture = await createSlackMessageFixture(t);
  const image = {
    id: 'F-image',
    created: 1700000000,
    name: null,
    title: null,
    mimetype: 'image/png',
    filetype: 'png',
    pretty_type: 'PNG',
    editable: false,
    size: Buffer.byteLength('fixture image'),
    mode: 'hosted' as const,
    is_external: false,
    external_type: null,
    is_public: false,
    public_url_shared: false,
    display_as_bot: false,
    username: null,
    url_private_download: fixture.imageUrl,
    permalink: 'https://slack.example.test/files/F-image',
    channels: null,
    groups: null,
  };

  await fixture.emit({
    ...message('message', '1700000000.000001'),
    type: 'message',
    subtype: 'file_share',
    files: [
      image,
      {
        ...image,
        id: 'F-document',
        mimetype: 'text/plain',
      },
      {
        ...image,
        id: 'F-no-url',
        url_private_download: undefined,
      },
    ],
  });

  const downloads = fixture.requests.filter(request => request.url.pathname === '/slack-image');
  const runs = fixture.requests.filter(request =>
    request.method === 'POST' && request.url.pathname === '/api/v1/runs');

  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].headers.authorization, 'Bearer xoxb-fixture-only');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].headers.authorization, 'Bearer delegated-U-fixture');
  assert.deepEqual(runs[0].body.content, [
    { type: 'text', text: 'Hello from Slack' },
    { type: 'image', url: `data:image/png;base64,${Buffer.from('fixture image').toString('base64')}` },
  ]);
  assert.deepEqual(fixture.sent, [
    { text: 'Fixture response', thread_ts: '1700000000.000001' },
  ]);
});

test('Slack mention metadata-only file entries do not prevent text dispatch', { timeout: 10_000 }, async t => {
  const fixture = await createSlackMessageFixture(t);

  await fixture.emit({
    ...message('app_mention'),
    type: 'app_mention',
    files: [{ id: 'F-metadata-only' }] as never,
  });

  const run = fixture.requests.find(request =>
    request.method === 'POST' && request.url.pathname === '/api/v1/runs');

  assert.ok(run);
  assert.deepEqual(run.body.content, [{ type: 'text', text: 'Hello from Slack' }]);
  assert.deepEqual(fixture.sent, ['Fixture response']);
});

for (const type of ['message', 'app_mention'] as const) {
  test(`plain Slack ${type} preserves the full prompt and thread`, async t => {
    const f = await createSlackMessageFixture(t);

    await f.emit({ ...message(type, '1700000000.000001'), text: type === 'app_mention' ? '<@BOT> hello world' : 'hello world' });

    const run = f.requests.find(request => request.method === 'POST' && request.url.pathname.endsWith('/runs'));

    assert.deepEqual(run?.body.content, [{ type: 'text', text: 'hello world' }]);
    assert.deepEqual(f.sent, [{ text: 'Fixture response', thread_ts: '1700000000.000001' }]);
  });
}

test('Slack rejects too many images before downloading or creating a Run', async t => {
  const f = await createSlackMessageFixture(t);

  await f.emit({
    ...message('app_mention'),
    type: 'app_mention',
    files: Array.from({ length: 5 }, (_, index) => ({
      id: `F-${index}`, mimetype: 'image/png', url_private_download: f.imageUrl,
    })) as never,
  });

  assert.equal(f.requests.some(request => request.url.pathname === '/slack-image' || request.method === 'POST' && request.url.pathname.endsWith('/runs')), false);
  assert.deepEqual(f.sent, ['Send at most 4 images per message.']);
});

test('Slack rejects an oversized streamed image without creating a text-only Run', async t => {
  const f = await createSlackMessageFixture(t, { imageBytes: 26 * 1024 * 1024 });
  const file = { id: 'F-large', mimetype: 'image/png', url_private_download: f.imageUrl };

  await f.emit({
    ...message('app_mention'),
    type: 'app_mention',
    files: [file] as never,
  });

  assert.equal(f.requests.filter(request => request.url.pathname === '/slack-image').length, 1);
  assert.equal(f.requests.some(request => request.method === 'POST' && request.url.pathname.endsWith('/runs')), false);
  assert.deepEqual(f.sent, ['Images must be 10 MiB or smaller.']);
});

test('Slack keeps text before image links in the original DM thread', async t => {
  const threadTs = '1700000000.123456';
  const fixture = await createSlackMessageFixture(t, {
    responseContent: [
      { type: 'image', url: 'https://example.com/first.png' },
      { type: 'text', text: 'First line' },
      { type: 'image', url: 'https://example.com/second.png' },
      { type: 'text', text: 'Second line' },
    ],
  });

  await fixture.emit(message('message', threadTs));

  assert.deepEqual(fixture.sent, [{
    text: 'First line\nSecond line\nhttps://example.com/first.png\nhttps://example.com/second.png',
    thread_ts: threadTs,
  }]);
});

test('Slack sends an image-only reply without a leading newline', async t => {
  const url = 'https://example.com/image.png';
  const fixture = await createSlackMessageFixture(t, { responseContent: [{ type: 'image', url }] });

  await fixture.emit(message('app_mention'));

  assert.deepEqual(fixture.sent, [url]);
});

test('Slack preserves the fallback for an empty reply', async t => {
  const fixture = await createSlackMessageFixture(t, { responseContent: [] });

  await fixture.emit(message('message'));

  assert.deepEqual(fixture.sent, ['_No response from GAIA._']);
});

test('Slack fallback chat preserves an unrecognized command token as prompt text', async t => {
  const f = await createSlackMessageFixture(t);

  await f.emit({ ...message('message'), text: '!unknown hello world' });

  const run = f.requests.find(request => request.method === 'POST' && request.url.pathname.endsWith('/runs'));

  assert.deepEqual(run?.body.content, [{ type: 'text', text: '!unknown hello world' }]);
});


for (const threadTs of [undefined, '1700000000.000001']) {
  test(`Slack channel linking redirects to a DM without creating a claim token; threaded=${!!threadTs}`, async t => {
    const fixture = await createSlackMessageFixture(t, { linked: false });

    await fixture.emit({ ...message('app_mention', threadTs), text: '<@BOT> !link' });

    const text = 'Send !link in a direct message to this bot to link your GAIA account.';

    assert.deepEqual(fixture.requests, []);
    assert.deepEqual(fixture.sent, [threadTs ? { text, thread_ts: threadTs } : text]);
  });
}

for (const type of ['message', 'app_mention'] as const) {
  for (const threadTs of [undefined, '1700000000.000001']) {
    test(`long Slack ${type} output splits intact; threaded=${!!threadTs}`, async t => {
      const text = 'a'.repeat(3999) + '😀\n  ' + 'long answer '.repeat(4000) + 'TAIL_MARKER';
      const fixture = await createSlackMessageFixture(t, { responseText: text });

      await fixture.emit(message(type, threadTs));

      const chunks = fixture.sent.map(payload => typeof payload === 'string' ? payload : ('text' in payload ? payload.text ?? '' : ''));

      assert.ok(chunks.length > 1);
      assert.equal(chunks.join(''), text);
      assert.ok(chunks.every(chunk => chunk.length <= 4000 && !/[\uD800-\uDBFF]$/.test(chunk)));
      assert.ok(fixture.sent.every(payload => threadTs
        ? typeof payload === 'object' && payload.thread_ts === threadTs
        : typeof payload === 'string'));
      assert.equal(fixture.requests.filter(request => request.method === 'POST' && request.url.pathname === '/api/v1/runs').length, 1);
    });
  }
}

for (const failure of ['partial-send', 'truncation-warning'] as const) {
  test(`Slack ${failure} reports incomplete delivery without replaying the Run`, async t => {
    const fixture = await createSlackMessageFixture(t, {
      responseText: 'x'.repeat(9000),
      failSendAt: failure === 'partial-send' ? 2 : undefined,
      warningSendAt: failure === 'truncation-warning' ? 1 : undefined,
    });
    const threadTs = '1700000000.000001';

    await fixture.emit(message('app_mention', threadTs));

    assert.deepEqual(fixture.sent, [
      { text: 'x'.repeat(4000), thread_ts: threadTs },
      { text: 'GAIA could not deliver the complete response. Check the conversation in GAIA before retrying.', thread_ts: threadTs },
    ]);
    assert.equal(fixture.requests.filter(request => request.method === 'POST' && request.url.pathname === '/api/v1/runs').length, 1);
  });
}

for (const type of ['message', 'app_mention'] as const) {
  for (const failure of ['partial-send', 'uncertain-first-send', 'truncation-warning'] as const) {
    test(`Slack ${type} ${failure} contains a failed recovery notice without retry advice`, async t => {
      const fixture = await createSlackMessageFixture(t, {
        responseText: 'x'.repeat(9000),
        failSendAt: failure === 'partial-send' ? [2, 3]
          : failure === 'uncertain-first-send' ? [1, 2] : [2],
        warningSendAt: failure === 'truncation-warning' ? 1 : undefined,
      });
      const threadTs = '1700000000.000001';

      await fixture.emit(message(type, threadTs));

      const attempted = fixture.attempted.map(payload => typeof payload === 'string' ? payload : ('text' in payload ? payload.text ?? '' : ''));

      assert.equal(attempted.length, failure === 'partial-send' ? 3 : 2);
      assert.equal(attempted.at(-1), 'GAIA could not deliver the complete response. Check the conversation in GAIA before retrying.');
      assert.ok(attempted.every(text => !text.includes('Please try again')));
      assert.ok(fixture.attempted.every(payload => typeof payload === 'object' && payload.thread_ts === threadTs));
      assert.ok(fixture.errors.includes('[SlackBot] Failed to send bounded error notice'));
      assert.ok(!fixture.errors.some(error => /DM handling failed|Mention handling failed/.test(error)));
      assert.equal(fixture.requests.filter(request => request.method === 'POST' && request.url.pathname === '/api/v1/runs').length, 1);
    });
  }
}

for (const type of ['message', 'app_mention'] as const) {
  for (const linked of [true, false]) {
    test(`Slack ${type} preserves linked=${linked} authorization and threads when profiles are unavailable`, async t => {
      const fixture = await createSlackMessageFixture(t, { linked, profileFailure: true });
      const threadTs = '1700000000.000001';

      await fixture.emit(message(type, threadTs));

      assert.deepEqual(fixture.userLookups, []);
      assert.equal(fixture.requests.filter(request => request.url.pathname.endsWith('/external-session-exchanges')).length, 1);
      assert.equal(fixture.requests.filter(request => request.method === 'POST' && request.url.pathname.endsWith('/runs')).length, linked ? 1 : 0);
      assert.equal(fixture.sent.length, 1);
      assert.deepEqual(fixture.sent[0], {
        text: linked ? 'Fixture response'
          : 'Your Slack account is not linked to a GAIA account yet. Send !link in a direct message to this bot to connect your GAIA account, then try again.',
        thread_ts: threadTs,
      });
    });
  }
}

test('Slack private linking falls back to a display name when profile lookup fails', async t => {
  const fixture = await createSlackMessageFixture(t, { profileFailure: true, linked: false });

  await fixture.emit({ ...message('message'), text: '!link' });

  assert.deepEqual(fixture.userLookups, ['U-fixture']);
  assert.equal(fixture.requests.length, 1);
  assert.deepEqual(fixture.requests[0].body, {
    provider: 'slack',
    providerUserId: 'U-fixture',
    providerUsername: 'Slack User',
  });
  assert.match(String(fixture.sent[0]), /https:\/\/gaia\.example\.test\/link\/fixture-only/);
});

test('Slack channel linking skips profile lookup even when it is unavailable', async t => {
  const fixture = await createSlackMessageFixture(t, { profileFailure: true });

  await fixture.emit({ ...message('app_mention'), text: '<@BOT> !link' });

  assert.deepEqual(fixture.userLookups, []);
  assert.deepEqual(fixture.requests, []);
  assert.deepEqual(fixture.sent, ['Send !link in a direct message to this bot to link your GAIA account.']);
});
