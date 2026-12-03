import assert from 'node:assert/strict';
import test from 'node:test';
import {
  captureResponder,
  eventually,
  interactiveFixture,
} from './fixtures/InteractiveBotFixture.js';

const reference = { source: 'discord', sourceConversationId: 'scope-one' };
const expected = 'Recovered prefix. Retained partial answer';

for (const mode of ['interrupted', 'approval'] as const) {
  for (const resultSource of ['result', 'snapshot', 'stream'] as const) {
    test(`Stop after ${mode} resumes delivers ${resultSource} output once without replaying a Run`, async (t) => {
      const fixture = await interactiveFixture(t, mode, {
        holdAfterResume: true,
        recoveryText: 'Recovered prefix. ',
        resultContent: [{ type: 'text', text: expected }],
        failResult: resultSource !== 'result',
        omitRecoveryOnCancel: resultSource === 'stream',
      });
      const capture = captureResponder(true);
      const context = fixture.service.context(fixture.session, reference, capture.responder);

      const chat = context.chat('Start a request that will need resuming');

      if (mode === 'approval') {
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

      await eventually(
        () => fixture.requests.filter((request) => request.path.endsWith('/events')).length === 2,
      );

      const stop = capture.posted[0].buttons?.find((button) => button.label === 'Stop');

      assert.ok(stop?.actionId);
      await fixture.service.action(
        stop.actionId,
        'discord',
        fixture.session.providerUserId,
        capture.responder,
      );
      await eventually(
        () => capture.edits.at(-1)?.text === 'Generation stopped — partial response.',
      );
      await chat;

      assert.equal(capture.delivered.length, 1);
      const output = capture.delivered[0] as { type: string; text: string }[];

      assert.equal(output.map((item) => item.text).join(''), expected);
      assert.ok(!capture.edits.at(-1)?.buttons?.some((button) => button.label === 'Recover'));
      assert.ok(capture.edits.at(-1)?.buttons?.some((button) => button.label === 'Open in GAIA'));
      assert.equal(
        fixture.requests.filter((request) => request.path.endsWith('/result')).length,
        1,
      );
      assert.equal(
        fixture.requests.filter(
          (request) => request.method === 'POST' && request.path.endsWith('/runs'),
        ).length,
        1,
      );

      await fixture.service.command(context, 'status');

      assert.equal(capture.delivered.length, 1);
      assert.equal(
        fixture.requests.filter((request) => request.path.endsWith('/cancel')).length,
        1,
      );
    });
  }
}
