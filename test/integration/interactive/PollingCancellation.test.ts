import assert from 'node:assert/strict';
import test from 'node:test';
import {
  captureResponder,
  eventually,
  interactiveFixture,
} from './fixtures/InteractiveBotFixture.js';

const reference = { source: 'discord', sourceConversationId: 'scope-one' };

for (const outcome of ['partial', 'empty', 'unavailable'] as const) {
  test(`polling Stop preserves ${outcome} results and existing Run controls`, async (t) => {
    const fixture = await interactiveFixture(t, 'held', {
      resultContent: outcome === 'partial' ? [{ type: 'text', text: 'Saved partial answer' }] : [],
      failResult: outcome === 'unavailable',
    });
    const capture = captureResponder();
    const chat = fixture.service
      .context(fixture.session, reference, capture.responder)
      .chat('Long request', {
        polling: true,
        providerStreamingEnabled: true,
      });

    await eventually(() =>
      fixture.requests.some((request) => request.path.endsWith('/runs/run-one')),
    );

    const stop = capture.posted[0].buttons?.find((button) => button.label === 'Stop');

    assert.ok(stop?.actionId);
    await fixture.service.action(
      stop.actionId,
      'discord',
      fixture.session.providerUserId,
      capture.responder,
    );
    await chat;

    const final = capture.edits.at(-1);

    assert.equal(fixture.run.status, 'cancelled');
    assert.equal(capture.delivered.length, outcome === 'partial' ? 1 : 0);
    assert.doesNotMatch(JSON.stringify(capture.delivered), /No assistant message returned/);

    if (outcome === 'partial') {
      assert.deepEqual(capture.delivered[0], [{ type: 'text', text: 'Saved partial answer' }]);
      assert.equal(final?.text, 'Generation stopped — partial response.');
    } else if (outcome === 'empty') {
      assert.equal(final?.text, 'Generation stopped.');
    } else {
      assert.match(
        final?.text ?? '',
        /Generation stopped.*could not be loaded.*Check the conversation/,
      );
    }

    assert.ok(!final?.buttons?.some((button) => ['Status', 'Recover'].includes(button.label)));
    assert.ok(final?.buttons?.some((button) => button.label === 'Open in GAIA'));
    assert.ok(!final?.buttons?.some((button) => button.label === 'Stop'));
    assert.equal(fixture.requests.filter((request) => request.path.endsWith('/result')).length, 1);
    assert.equal(
      fixture.requests.filter(
        (request) => request.path.endsWith('/runs') && request.method === 'POST',
      ).length,
      1,
    );
    assert.equal(fixture.requests.filter((request) => request.path.endsWith('/events')).length, 0);
    assert.ok(
      fixture.requests
        .filter((request) => !request.path.endsWith('/external-session-exchanges'))
        .every((request) => request.authorization === 'Bearer delegated-fixture'),
    );

    await fixture.service.command(
      fixture.service.context(fixture.session, reference, capture.responder),
      'status',
    );

    assert.match(capture.privateReplies.at(-1)?.text ?? '', /cancelled/);
  });
}
