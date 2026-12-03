import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { config } from '../../../src/config/config.js';
import { BACKEND_REQUEST_TIMEOUT_MS } from '../../../src/services/BackendRequestTimeouts.js';
import { captureResponder, interactiveFixture } from './fixtures/InteractiveBotFixture.js';

for (const provider of ['discord', 'slack', 'telegram'] as const) {
  test(`${provider} help describes supported commands privately without backend requests`, async (t) => {
    const fixture = await interactiveFixture(t);
    const capture = captureResponder(true);
    const session = { ...fixture.session, provider };
    const context = fixture.service.context(
      session,
      { source: provider, sourceConversationId: 'scope' },
      capture.responder,
    );
    const prefix = provider === 'telegram' ? '/' : '!';

    await fixture.service.command(context, 'help');

    const text = capture.privateReplies.at(-1)?.text ?? '';

    for (const command of ['chat', 'link', 'models', 'model', 'clear', 'stop', 'open', 'help']) {
      assert.ok(text.includes(`${prefix}${command}`));
    }

    assert.match(text, /\n\nCommands\n/);
    assert.doesNotMatch(text, /status|runId|--poll|--provider-stream|newassistant|!assistants/);
    assert.equal(text.includes(`${prefix}image`), provider !== 'slack');
    assert.equal(text.includes('!join'), provider === 'discord');
    assert.equal(text.includes('!unlink'), provider === 'discord');
    assert.equal(text.includes('/gaia help'), provider === 'slack');
    assert.equal(text.includes('Telegram'), provider === 'telegram');
    assert.deepEqual(fixture.requests, []);
    assert.deepEqual(capture.posted, []);
  });

  test(`${provider} model listing includes the stored selection and retains the entire catalog`, async (t) => {
    const fixture = await interactiveFixture(t, 'complete', {
      conversationModel: 'provider/model-3',
    });
    const capture = captureResponder(true);
    const session = { ...fixture.session, provider };
    const reference = { source: provider, sourceConversationId: 'scope:thread:one' };
    const context = fixture.service.context(session, reference, capture.responder);

    await fixture.service.command(context, 'model');

    const text = capture.privateReplies.at(-1)?.text ?? '';
    const lookup = fixture.requests.find((request) => request.path.endsWith('/conversations'));

    assert.match(text, /^Current model: provider\/model-3\n/);
    assert.match(text, /Available models \(12\)/);

    for (let index = 0; index < 12; index++) {
      assert.ok(text.split('\n').includes(`provider/model-${index}`));
    }

    assert.equal(lookup?.url.searchParams.get('source'), provider);
    assert.equal(
      lookup?.url.searchParams.get('sourceConversationId'),
      reference.sourceConversationId,
    );
    assert.equal(lookup?.authorization, 'Bearer delegated-fixture');
    assert.ok(fixture.requests.every((request) => request.method === 'GET'));

    await fixture.service.command(context, 'model', 'provider/model-10');
    await fixture.service.command(context, 'models');

    assert.match(capture.privateReplies.at(-1)?.text ?? '', /^Current model: provider\/model-10\n/);
  });
}

test('model listing shows the configured default without creating a conversation', async (t) => {
  const fixture = await interactiveFixture(t, 'complete', { existingConversation: false });
  const capture = captureResponder(true);
  const context = fixture.service.context(
    fixture.session,
    { source: 'discord', sourceConversationId: 'new-channel' },
    capture.responder,
  );

  await fixture.service.command(context, 'model');

  assert.ok(
    capture.privateReplies
      .at(-1)
      ?.text.startsWith(`New conversation model: ${config.defaultConversationModel}\n`),
  );
  assert.ok(fixture.requests.every((request) => request.method === 'GET'));
});

test('model listing preserves the stored model even when no catalog models are available', async (t) => {
  const fixture = await interactiveFixture(t, 'complete', {
    models: [],
    conversationModel: 'provider/retired-model',
  });
  const capture = captureResponder(true);
  const context = fixture.service.context(
    fixture.session,
    { source: 'discord', sourceConversationId: 'channel' },
    capture.responder,
  );

  await fixture.service.command(context, 'model');

  assert.match(
    capture.privateReplies.at(-1)?.text ?? '',
    /^Current model: provider\/retired-model\n/,
  );
  assert.match(capture.privateReplies.at(-1)?.text ?? '', /No chat models are available/);
});

test('the manual cancel alias uses the shared deadline without replaying an uncertain cancellation', async (t) => {
  const fixture = await interactiveFixture(t, 'held', { stallCancellation: true });
  const capture = captureResponder(true);
  const context = fixture.service.context(
    fixture.session,
    { source: 'discord', sourceConversationId: 'channel' },
    capture.responder,
  );
  const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
  const deadlines: number[] = [];

  t.mock.method(AbortSignal, 'timeout', (milliseconds: number) => {
    deadlines.push(milliseconds);

    return nativeTimeout(300);
  });

  await fixture.service.command(context, 'cancel', 'run-one');

  const notice = capture.privateReplies.at(-1);

  assert.match(notice?.text ?? '', /has not confirmed the Stop request/);
  assert.ok(notice?.buttons?.some((button) => button.label === 'Status'));
  assert.equal(fixture.requests.filter((request) => request.path.endsWith('/cancel')).length, 1);
  assert.ok(deadlines.every((milliseconds) => milliseconds === BACKEND_REQUEST_TIMEOUT_MS));
  assert.equal(fixture.run.status, 'running');
});
