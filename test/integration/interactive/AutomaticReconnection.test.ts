import assert from 'node:assert/strict';
import test from 'node:test';
import {
  captureResponder,
  eventually,
  interactiveFixture,
} from './fixtures/InteractiveBotFixture.js';

const reference = { source: 'discord', sourceConversationId: 'scope-one' };

for (const provider of ['discord', 'slack', 'telegram'] as const) {
  test(`${provider} reconnects an interrupted response without exposing recovery controls`, async (t) => {
    const fixture = await interactiveFixture(t, 'interrupted');
    const capture = captureResponder();
    const context = fixture.service.context(
      { ...fixture.session, provider },
      { source: provider, sourceConversationId: 'scope-one' },
      capture.responder,
    );

    await context.chat('Continue through a brief connection interruption');

    assert.deepEqual(capture.delivered, [[{ type: 'text', text: 'Canonical fixture answer' }]]);
    assert.equal(capture.posted.length, 1);
    assert.equal(fixture.requests.filter((request) => request.path.endsWith('/events')).length, 2);
    assert.equal(
      fixture.requests.filter(
        (request) => request.method === 'POST' && request.path.endsWith('/runs'),
      ).length,
      1,
    );
    assert.doesNotMatch(
      JSON.stringify([...capture.posted, ...capture.edits]),
      /Recover|Run run-one/,
    );
    assert.ok(
      fixture.requests.every((request) => request.authorization === 'Bearer delegated-fixture'),
    );
  });
}

test('cancellation during a detached stream retrieves saved partial output without reconnecting', async (t) => {
  const fixture = await interactiveFixture(t, 'interrupted', {
    cancelBeforeResume: true,
    resultContent: [{ type: 'text', text: 'Saved before cancellation' }],
  });
  const capture = captureResponder();
  const context = fixture.service.context(fixture.session, reference, capture.responder);

  await context.chat('A request cancelled before reconnection');

  assert.deepEqual(capture.delivered, [[{ type: 'text', text: 'Saved before cancellation' }]]);
  assert.equal(capture.edits.at(-1)?.text, 'Generation stopped — partial response.');
  assert.equal(fixture.requests.filter((request) => request.path.endsWith('/events')).length, 1);
  assert.equal(fixture.requests.filter((request) => request.path.endsWith('/result')).length, 1);
});

test('an unavailable saved result after detached cancellation points to GAIA without claiming an answer', async (t) => {
  const fixture = await interactiveFixture(t, 'interrupted', {
    cancelBeforeResume: true,
    failResult: true,
  });
  const capture = captureResponder();
  const context = fixture.service.context(fixture.session, reference, capture.responder);

  await context.chat('A request with no saved output available');

  assert.equal(capture.delivered.length, 0);
  assert.match(
    capture.edits.at(-1)?.text ?? '',
    /Generation stopped.*saved response could not be loaded/,
  );
  assert.deepEqual(
    capture.edits.at(-1)?.buttons?.map((button) => button.label),
    ['Open in GAIA'],
  );
});

test('Stop after the reconnect attempt fails still delivers the saved partial answer once', async (t) => {
  const fixture = await interactiveFixture(t, 'interrupted', { closeResumedStream: true });
  const capture = captureResponder();
  const context = fixture.service.context(fixture.session, reference, capture.responder);

  await context.chat('A request whose second stream also closes');

  const stop = capture.edits.at(-1)?.buttons?.find((button) => button.label === 'Stop');

  assert.ok(stop?.actionId);

  await fixture.service.action(
    stop.actionId,
    'discord',
    fixture.session.providerUserId,
    capture.responder,
  );
  await eventually(() => capture.edits.at(-1)?.text === 'Generation stopped — partial response.');

  assert.deepEqual(capture.delivered, [[{ type: 'text', text: 'Canonical fixture answer' }]]);
  assert.equal(fixture.requests.filter((request) => request.path.endsWith('/events')).length, 2);
  assert.equal(fixture.requests.filter((request) => request.path.endsWith('/cancel')).length, 1);

  await fixture.service.command(context, 'status');

  assert.equal(capture.delivered.length, 1);
});

for (const result of ['unavailable', 'empty'] as const) {
  test(`streaming Stop keeps received text when its saved result is ${result}`, async (t) => {
    const fixture = await interactiveFixture(t, 'held', {
      failResult: result === 'unavailable',
      resultContent: [],
    });
    const capture = captureResponder();
    const context = fixture.service.context(fixture.session, reference, capture.responder);
    const chat = context.chat('A streaming request');

    await eventually(() => fixture.requests.some((request) => request.path.endsWith('/events')));

    const stop = capture.posted[0].buttons?.find((button) => button.label === 'Stop');

    assert.ok(stop?.actionId);

    await fixture.service.action(
      stop.actionId,
      'discord',
      fixture.session.providerUserId,
      capture.responder,
    );
    await chat;

    assert.deepEqual(capture.delivered, [[{ type: 'text', text: 'Retained partial answer' }]]);
    assert.equal(capture.edits.at(-1)?.text, 'Generation stopped — partial response.');
  });
}
