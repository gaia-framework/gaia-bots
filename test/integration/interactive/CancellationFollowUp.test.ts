import assert from 'node:assert/strict';
import test from 'node:test';
import type { BotView } from '../../../src/common/interactive/BotResponder.js';
import {
  captureResponder,
  eventually,
  interactiveFixture,
} from './fixtures/InteractiveBotFixture.js';

const reference = { source: 'discord', sourceConversationId: 'scope-one' };

for (const path of ['chat', 'approval'] as const) {
  test(`${path} preserves Stop when the recovery lookup fails`, async (t) => {
    const fixture = await interactiveFixture(t, path === 'chat' ? 'interrupted' : 'approval', {
      holdAfterResume: true,
      failRecoveryAt: path === 'chat' ? 1 : 3,
    });
    const capture = captureResponder(true);
    const context = fixture.service.context(fixture.session, reference, capture.responder);

    await context.chat('A request whose state cannot be read');

    if (path === 'approval') {
      const approve = capture.privateReplies
        .at(-1)
        ?.buttons?.find((button) => button.label === 'Approve');

      assert.ok(approve?.actionId);
      await fixture.service.action(
        approve.actionId,
        'discord',
        fixture.session.providerUserId,
        capture.responder,
      );
      await eventually(() => capture.edits.at(-1)?.text.includes('could not confirm') ?? false);
    }

    assert.ok(capture.edits.at(-1)?.buttons?.some((button) => button.label === 'Stop'));
    assert.ok(capture.edits.at(-1)?.buttons?.some((button) => button.label === 'Open in GAIA'));
    assert.equal(capture.delivered.length, 0);
  });
}

for (const path of ['chat', 'approval'] as const) {
  test(`${path} follows Stop while the final interruption edit is pending`, async (t) => {
    const fixture = await interactiveFixture(t, path === 'chat' ? 'interrupted' : 'approval', {
      closeResumedStream: true,
      holdAfterResume: true,
    });
    const capture = captureResponder(true);
    const post = capture.responder.post;
    let editHeld = false;
    let releaseEdit!: () => void;
    const pendingEdit = new Promise<void>((resolve) => {
      releaseEdit = resolve;
    });

    t.after(releaseEdit);

    capture.responder.post = async (view) => {
      const handle = await post(view);

      return {
        async update(next: BotView) {
          if (next.text.includes('lost the connection')) {
            editHeld = true;
            await pendingEdit;
          }

          await handle.update(next);
        },
      };
    };

    const context = fixture.service.context(fixture.session, reference, capture.responder);
    const chat = context.chat('Stop during the final status edit');

    if (path === 'approval') {
      await chat;

      const approve = capture.privateReplies
        .at(-1)
        ?.buttons?.find((button) => button.label === 'Approve');

      assert.ok(approve?.actionId);
      await fixture.service.action(
        approve.actionId,
        'discord',
        fixture.session.providerUserId,
        capture.responder,
      );
    }

    await eventually(() => editHeld);
    await fixture.service.command(context, 'stop');

    assert.equal(fixture.run.status, 'cancelled');
    assert.equal(capture.delivered.length, 0);

    releaseEdit();
    await chat;
    await eventually(() => capture.delivered.length === 1);

    assert.equal(capture.edits.at(-1)?.text, 'Generation stopped — partial response.');
    assert.equal(fixture.requests.filter((request) => request.path.endsWith('/cancel')).length, 1);
    assert.equal(fixture.requests.filter((request) => request.path.endsWith('/result')).length, 1);
  });
}

for (const result of ['empty', 'unavailable', 'source-only'] as const) {
  test(`Stop retains received output across listeners when the saved result is ${result}`, async (t) => {
    const fixture = await interactiveFixture(t, 'interrupted', {
      closeResumedStream: true,
      recoveryText: 'Saved prefix. ',
      recoveryWebSources: { version: 1, entries: [{ url: 'https://example.com/source', citedInAnswer: true }] },
      resumedCloseText: 'Received before disconnect.',
      omitRecoveryAfterSequence: 4,
      resultContent: [],
      resultWebSources: result === 'source-only'
        ? { version: 1, entries: [{ url: 'https://example.com/saved-source', citedInAnswer: true }] } : undefined,
      failResult: result === 'unavailable',
    });
    const capture = captureResponder(true);
    const context = fixture.service.context(fixture.session, reference, capture.responder);

    await context.chat('A request with transient output');
    await fixture.service.command(context, 'stop');
    await eventually(() => capture.delivered.length === 1);

    assert.deepEqual(capture.delivered, [
      [{ type: 'text', text: 'Saved prefix. Received before disconnect.' },
        { type: 'text', text: `Sources:\n[1] https://example.com/${result === 'source-only' ? 'saved-source' : 'source'}` }],
    ]);
    assert.equal(fixture.requests.filter((request) => request.path.endsWith('/events')).length, 2);
    assert.equal(
      fixture.requests.filter(
        (request) => request.method === 'POST' && request.path.endsWith('/runs'),
      ).length,
      1,
    );
  });
}
