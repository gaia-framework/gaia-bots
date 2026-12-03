import assert from 'node:assert/strict';
import test from 'node:test';
import { RunChatFailure } from '../../../src/services/RunChatService.js';
import { config } from '../../../src/config/config.js';
import { runChatFixture, session, reference } from './fixtures/RunChatFixture.js';

const delta = 'event: message.delta\ndata: {"delta":"Unfinished answer"}\n\n';

test('a completed canonical source-only snapshot supersedes provisional streamed text', async t => {
  const f = await runChatFixture(t, {
    status: 'completed', events: delta + 'event: run.completed\ndata: {}\n\n', resultContent: [],
    resultWebSources: { version: 1, entries: [{ url: 'https://example.com/source', citedInAnswer: true }] },
  });
  const response = await f.service.sendMessageWithRunStream(session, reference, 'hello');

  assert.equal(response.text, 'Sources:\n[1] https://example.com/source');
  assert.equal(response.outcome, 'completed');
});

for (const mode of ['stream', 'poll'] as const) {
  test(`${mode} retains canonical source metadata until final text projection`, async (t) => {
    const f = await runChatFixture(t, {
      status: 'completed',
      resultContent: [{ type: 'text', text: 'Saved answer' }],
      resultWebSources: {
        version: 1, entries: [{
          sourceRef: 'capture', toolInvocationId: 'invocation', url: 'https://example.com/source',
          observedKind: 'extracted_page', observedAt: '2026-10-20T00:00:00.000Z', citedInAnswer: true,
        }]
      },
    });
    const response = mode === 'stream'
      ? await f.service.sendMessageWithRunStream(session, reference, 'hello')
      : await f.service.sendMessageWithRunDetailed(session, reference, 'hello');
    const text = 'text' in response ? response.text : response.content.map(item => item.text).join('\n');

    assert.equal(text, 'Saved answer\nSources:\n[1] example.com · Opened\nhttps://example.com/source');
    assert.equal(f.requests.filter(request => request.path.endsWith('/result')).length, 1);
    assert.equal(f.requests.filter(request => request.method === 'POST').length, 1);
  });
}

for (const disconnect of [false, true]) {
  test(`incomplete SSE labels partial output and checks the original Run; disconnect=${disconnect}`, async (t) => {
    const f = await runChatFixture(t, { events: delta, disconnect });
    const result = await f.service.sendMessageWithRunStream(session, reference, 'hello');

    assert.equal(result.outcome, 'interrupted');
    assert.match(result.text, /interrupted.*run-fixture.*may still be running/s);
    assert.match(result.text, /Partial output:\nUnfinished answer/);
    assert.equal(result.result, null);
    assert.equal(f.requests.filter((request) => request.method === 'POST').length, 1);
    assert.ok(f.requests.some((request) => request.path.endsWith('/runs/run-fixture')));
    assert.ok(
      f.requests.every((request) => request.authorization === 'Bearer delegated-fixture-token'),
    );
  });
}

for (const status of ['completed', 'cancelled', 'failed'] as const) {
  test(`early SSE close recovers the existing Run's ${status} state`, async (t) => {
    const f = await runChatFixture(t, { events: delta, status });
    const pending = f.service.sendMessageWithRunStream(session, reference, 'hello');

    if (status === 'failed') {
      await assert.rejects(
        pending,
        (error) => error instanceof RunChatFailure && error.code === 'fixture_failure',
      );
    } else {
      const result = await pending;

      assert.equal(result.outcome, status);
      assert.equal(result.text, status === 'completed' ? 'Canonical answer' : 'Unfinished answer');
      assert.equal(
        f.requests.some((request) => request.path.endsWith('/result')),
        status === 'completed',
      );
    }

    assert.equal(f.requests.filter((request) => request.method === 'POST').length, 1);
  });
}

test('approval events forward the lifecycle callback and give a review notice without approving or replaying', async (t) => {
  const f = await runChatFixture(t, {
    events:
      'event: approval.required\ndata: {"approvalRequestId":"approval-fixture","summary":"private tool detail"}\n\n',
  });
  let approvals = 0;
  const result = await f.service.sendMessageWithRunStream(session, reference, 'hello', {
    onApprovalRequired: (approval) => {
      assert.equal(approval.approvalRequestId, 'approval-fixture');
      approvals++;
    },
  });

  assert.equal(approvals, 1);
  assert.equal(result.outcome, 'approval_required');
  assert.match(result.text, /waiting for approval.*GAIA/);
  assert.doesNotMatch(result.text, /private tool detail|No assistant/);
  assert.equal(f.requests.filter((request) => request.method === 'POST').length, 1);
  assert.equal(
    f.requests.some((request) => request.path.endsWith('/result')),
    false,
  );
});

for (const mode of ['stream', 'poll'] as const) {
  test(`${mode} recognizes waiting_for_approval in Run state`, async (t) => {
    const f = await runChatFixture(t, { events: delta, statusDetail: 'waiting_for_approval' });
    const result =
      mode === 'stream'
        ? await f.service.sendMessageWithRunStream(session, reference, 'hello')
        : await f.service.sendMessageWithRunDetailed(session, reference, 'hello');
    const text = 'text' in result ? result.text : result.content[0].text;

    assert.match(text ?? '', /waiting for approval.*GAIA/);
    assert.equal(f.requests.filter((request) => request.method === 'POST').length, 1);
  });
}

test('a failed recovery lookup still labels an interrupted stream', async (t) => {
  const f = await runChatFixture(t, { events: delta, failStateLookup: true });
  const result = await f.service.sendMessageWithRunStream(session, reference, 'hello');

  assert.equal(result.outcome, 'interrupted');
  assert.match(result.text, /Check the conversation in GAIA before retrying/);
});

test('new conversations use the configured model and preserve delegated authorization', async (t) => {
  const previous = config.defaultConversationModel;

  t.after(() => {
    config.defaultConversationModel = previous;
  });
  config.defaultConversationModel = 'fixture/provider-model';

  const f = await runChatFixture(t, { existingConversation: false });

  await f.conversations.findOrCreateConversation(session, reference);

  const request = f.requests.find((item) => item.method === 'POST');

  assert.equal(request?.body.model, 'fixture/provider-model');
  assert.equal(request?.authorization, 'Bearer delegated-fixture-token');
});

test('polling lookup failure identifies the existing Run without suggesting a duplicate request', async (t) => {
  const f = await runChatFixture(t, { failStateLookup: true });

  await assert.rejects(
    f.service.sendMessageWithRunDetailed(session, reference, 'hello'),
    (error) => {
      assert.ok(error instanceof RunChatFailure);
      assert.equal(error.retryable, false);
      assert.match(error.message, /Could not confirm.*run-fixture.*before retrying/);
      return true;
    },
  );
  assert.equal(f.requests.filter((request) => request.method === 'POST').length, 1);
});

for (const mode of ['stream', 'poll'] as const) {
  test(`${mode} preserves known completion when the final result cannot be loaded`, async (t) => {
    const f = await runChatFixture(t, { status: 'completed', failResult: true });
    const pending =
      mode === 'stream'
        ? f.service.sendMessageWithRunStream(session, reference, 'hello')
        : f.service.sendMessageWithRunDetailed(session, reference, 'hello');

    await assert.rejects(pending, (error) => {
      assert.ok(error instanceof RunChatFailure);
      assert.equal(error.retryable, false);
      assert.match(error.message, /run-fixture completed.*final response could not be loaded/);
      return true;
    });
    assert.equal(f.requests.filter((request) => request.method === 'POST').length, 1);
  });
}

test('non-Discord polling consumers receive an explicit cancellation notice', async (t) => {
  const f = await runChatFixture(t, { status: 'cancelled', emptyResult: true });
  const result = await f.service.sendMessageWithRun(session, reference, 'hello');

  assert.deepEqual(result, [{ type: 'text', text: 'Generation stopped.' }]);
});

test('polling retrieves the original cancelled Run result using delegated authorization', async (t) => {
  const content = [{ type: 'text' as const, text: 'Saved partial answer' }];
  const f = await runChatFixture(t, { status: 'cancelled', resultContent: content });
  const result = await f.service.sendMessageWithRunDetailed(session, reference, 'hello');

  assert.equal(result.finalStatus, 'cancelled');
  assert.deepEqual(result.content, content);
  assert.equal(result.cancellationNotice, 'Generation stopped — partial response.');
  assert.ok(result.result);
  assert.equal(f.requests.filter((request) => request.path.endsWith('/result')).length, 1);
  assert.equal(f.requests.filter((request) => request.method === 'POST').length, 1);
  assert.ok(
    f.requests.every((request) => request.authorization === 'Bearer delegated-fixture-token'),
  );
  assert.equal(
    f.requests.some((request) => request.path.endsWith('/events')),
    false,
  );
});

for (const content of [
  [],
  [{ type: 'text' as const, text: '' }],
  [{ type: 'text' as const, text: ' \n ' }],
]) {
  test(`cancelled polling ignores empty saved content: ${JSON.stringify(content)}`, async (t) => {
    const f = await runChatFixture(t, { status: 'cancelled', resultContent: content });
    const result = await f.service.sendMessageWithRunDetailed(session, reference, 'hello');

    assert.deepEqual(result.content, []);
    assert.equal(result.cancellationNotice, 'Generation stopped.');
    assert.equal(f.requests.filter((request) => request.method === 'POST').length, 1);
  });
}

test('a cancelled result retrieval failure preserves cancellation without replaying the prompt', async (t) => {
  const f = await runChatFixture(t, { status: 'cancelled', failResult: true });
  const result = await f.service.sendMessageWithRunDetailed(session, reference, 'hello');

  assert.equal(result.finalStatus, 'cancelled');
  assert.equal(result.result, null);
  assert.deepEqual(result.content, []);
  assert.match(
    result.cancellationNotice ?? '',
    /Generation stopped.*could not be loaded.*Check the conversation/,
  );
  assert.equal(f.requests.filter((request) => request.path.endsWith('/result')).length, 1);
  assert.equal(f.requests.filter((request) => request.method === 'POST').length, 1);
});

test('ordinary polling consumers receive the stopped notice and saved partial response', async (t) => {
  const f = await runChatFixture(t, {
    status: 'cancelled',
    resultContent: [{ type: 'text', text: 'Saved partial answer' }],
  });
  const result = await f.service.sendMessageWithRun(session, reference, 'hello');

  assert.deepEqual(result, [
    { type: 'text', text: 'Generation stopped — partial response.' },
    { type: 'text', text: 'Saved partial answer' },
  ]);
  assert.equal(f.requests.filter((request) => request.method === 'POST').length, 1);
});

for (const event of ['run.failed', 'error']) {
  test(`terminal ${event} keeps the backend failure instead of returning partial success`, async (t) => {
    const f = await runChatFixture(t, {
      events:
        delta +
        `event: ${event}\ndata: {"errorCode":"execution_failed","errorMessage":"Run failed","errorRetryable":false}\n\n`,
    });

    await assert.rejects(
      f.service.sendMessageWithRunStream(session, reference, 'hello'),
      (error) => error instanceof RunChatFailure && error.code === 'execution_failed',
    );
    assert.equal(
      f.requests.some((request) => request.path.endsWith('/result')),
      false,
    );
  });
}

test('explicit stream cancellation preserves partial output with a cancelled outcome', async (t) => {
  const f = await runChatFixture(t, { events: delta + 'event: run.cancelled\ndata: {}\n\n' });
  const result = await f.service.sendMessageWithRunStream(session, reference, 'hello');

  assert.equal(result.outcome, 'cancelled');
  assert.equal(result.text, 'Unfinished answer');
  assert.equal(result.result, null);
});
