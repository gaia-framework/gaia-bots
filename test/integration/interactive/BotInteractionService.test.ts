import assert from 'node:assert/strict';
import test from 'node:test';
import {
  captureResponder,
  eventually,
  interactiveFixture,
} from './fixtures/InteractiveBotFixture.js';

const reference = { source: 'discord', sourceConversationId: 'scope-one' };

for (const provider of ['discord', 'slack', 'telegram'] as const) {
  test(`${provider} model and help instructions show only that platform's command prefix`, async (t) => {
    const fixture = await interactiveFixture(t);
    const capture = captureResponder(true);
    const context = fixture.service.context(
      { ...fixture.session, provider },
      { ...reference, source: provider },
      capture.responder,
    );
    const prefix = provider === 'telegram' ? '/' : '!';
    const otherPrefix = provider === 'telegram' ? '!' : '/';

    await fixture.service.command(context, 'models');

    const modelInstructions = capture.privateReplies
      .at(-1)
      ?.text.split('\n')
      .find((line) => line.startsWith('Select one with '));

    assert.equal(modelInstructions, `Select one with ${prefix}model <id>.`);

    await fixture.service.command(context, 'help');

    const help = capture.privateReplies.at(-1)?.text ?? '';

    for (const command of ['models', 'model', 'clear', 'stop', 'open']) {
      assert.ok(help.includes(`${prefix}${command}`));
      assert.ok(!help.includes(`${otherPrefix}${command}`));
    }

    assert.equal(help.includes('Telegram'), provider === 'telegram');
    assert.doesNotMatch(help, /recover|runId|status/i);
  });
}

for (const provider of ['discord', 'slack', 'telegram'] as const) {
  test(`${provider} chat creates one Run, posts native controls and delivers one canonical result`, async (t) => {
    const fixture = await interactiveFixture(t);
    const capture = captureResponder();
    const context = fixture.service.context(
      { ...fixture.session, provider },
      { ...reference, source: provider },
      capture.responder,
    );

    await context.chat('A fixture prompt');

    assert.equal(
      fixture.requests.filter(
        (request) => request.path.endsWith('/runs') && request.method === 'POST',
      ).length,
      1,
    );
    assert.equal(capture.delivered.length, 1);
    assert.equal(capture.edits.at(-1)?.text, 'GAIA finished.');
    assert.ok(capture.posted[0].buttons?.some((button) => button.label === 'Stop'));
    assert.ok(
      !capture.posted[0].buttons?.some((button) => ['Status', 'Recover'].includes(button.label)),
    );
    assert.deepEqual(
      capture.edits.at(-1)?.buttons?.map((button) => button.label),
      ['Open in GAIA'],
    );
    assert.equal(
      capture.edits.at(-1)?.buttons?.find((button) => button.url)?.url,
      'https://gaia.example/conversations/conversation-one',
    );
    assert.ok(
      fixture.requests.every((request) => request.authorization === 'Bearer delegated-fixture'),
    );
  });
}

for (const decision of ['Approve', 'Reject'] as const) {
  test(`${decision} is private, reauthenticates the actor and resumes the same Run once`, async (t) => {
    const fixture = await interactiveFixture(t, 'approval');
    const capture = captureResponder(false);
    const privateCapture = captureResponder(true, 'owner-private-chat');
    const context = fixture.service.context(fixture.session, reference, capture.responder);

    await context.chat('An approval-gated request');
    assert.equal(capture.privateReplies.length, 0);
    assert.ok(
      !JSON.stringify([...capture.posted, ...capture.edits]).includes('private-approval-detail'),
    );

    const review = capture.edits
      .at(-1)
      ?.buttons?.find((button) => button.label === 'Review approval privately');

    assert.ok(review?.actionId);
    await fixture.service.action(
      review.actionId,
      'discord',
      fixture.session.providerUserId,
      privateCapture.responder,
    );

    const panel = privateCapture.privateReplies.at(-1);

    assert.match(panel?.text ?? '', /private-approval-detail/);

    const button = panel?.buttons?.find((candidate) => candidate.label === decision);

    assert.ok(button?.actionId);
    await fixture.service.action(
      button.actionId,
      'discord',
      fixture.session.providerUserId,
      privateCapture.responder,
    );
    await eventually(() => capture.delivered.length === 1);
    await fixture.service.action(
      button.actionId,
      'discord',
      fixture.session.providerUserId,
      privateCapture.responder,
    );

    assert.equal(
      fixture.requests.filter((request) => request.path.endsWith(`/${decision.toLowerCase()}`))
        .length,
      1,
    );
    assert.equal(
      fixture.requests.filter(
        (request) => request.path.endsWith('/runs') && request.method === 'POST',
      ).length,
      1,
    );
    assert.ok(
      fixture.requests.filter((request) => request.path.endsWith('/external-session-exchanges'))
        .length >= 3,
    );
  });
}

for (const mismatch of ['other-user', 'other-channel', 'unlinked', 'relinked'] as const) {
  test(`button rejects ${mismatch} before a Run mutation`, async (t) => {
    const fixture = await interactiveFixture(t, 'approval');
    const capture = captureResponder();

    await fixture.service.context(fixture.session, reference, capture.responder).chat('fixture');

    const stop = capture.posted[0].buttons?.find((button) => button.label === 'Stop');

    assert.ok(stop?.actionId);

    if (mismatch === 'unlinked') fixture.unlink();
    if (mismatch === 'relinked') fixture.relink();

    const target = mismatch === 'other-channel' ? captureResponder(false, 'other-scope') : capture;

    await fixture.service.action(
      stop.actionId,
      'discord',
      mismatch === 'other-user' ? 'attacker' : fixture.session.providerUserId,
      target.responder,
    );
    assert.equal(fixture.requests.filter((request) => request.path.endsWith('/cancel')).length, 0);
    assert.ok(target.privateReplies.length > 0);
  });
}

test('Stop cancels the active Run and delivers its saved partial output', async (t) => {
  const fixture = await interactiveFixture(t, 'held', {
    resultContent: [{ type: 'text', text: 'Canonical saved partial answer' }],
  });
  const capture = captureResponder();
  const chat = fixture.service
    .context(fixture.session, reference, capture.responder)
    .chat('A long request');

  await eventually(
    () =>
      capture.posted.length === 1 &&
      fixture.requests.some((request) => request.path.endsWith('/events')),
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
  assert.equal(fixture.run.status, 'cancelled');
  assert.deepEqual(capture.delivered, [[{ type: 'text', text: 'Canonical saved partial answer' }]]);
  assert.equal(capture.edits.at(-1)?.text, 'Generation stopped — partial response.');
});

test('a lost Stop response retains status controls without claiming cancellation failed', async (t) => {
  const fixture = await interactiveFixture(t);
  const capture = captureResponder(true);
  const context = fixture.service.context(fixture.session, reference, capture.responder);

  fixture.loseCancellationResponse();
  await fixture.service.command(context, 'stop');

  const notice = capture.privateReplies.at(-1);
  const status = notice?.buttons?.find((button) => button.label === 'Status');

  assert.match(notice?.text ?? '', /has not confirmed the Stop request/);
  assert.ok(status?.actionId);
  assert.equal(fixture.run.status, 'cancelled');
  assert.equal(fixture.requests.filter((request) => request.path.endsWith('/cancel')).length, 1);

  await fixture.service.action(
    status.actionId,
    'discord',
    fixture.session.providerUserId,
    capture.responder,
  );

  assert.match(capture.privateReplies.at(-1)?.text ?? '', /cancelled/);
  assert.equal(fixture.requests.filter((request) => request.path.endsWith('/cancel')).length, 1);
  assert.equal(
    fixture.requests.filter(
      (request) => request.path.endsWith('/runs') && request.method === 'POST',
    ).length,
    0,
  );
});

test('a brief interruption automatically resumes after the durable cursor without a second Run', async (t) => {
  const fixture = await interactiveFixture(t, 'interrupted');
  const capture = captureResponder();
  const context = fixture.service.context(fixture.session, reference, capture.responder);

  await context.chat('A prompt whose first stream closes');

  const streams = fixture.requests.filter((request) => request.path.endsWith('/events'));

  assert.equal(streams.length, 2);
  assert.equal(streams[1].url.searchParams.get('after'), '3');
  assert.equal(
    fixture.requests.filter(
      (request) => request.path.endsWith('/runs') && request.method === 'POST',
    ).length,
    1,
  );
  assert.equal(capture.delivered.length, 1);
  assert.equal(capture.edits.at(-1)?.text, 'GAIA finished.');
  assert.doesNotMatch(JSON.stringify([...capture.edits, ...capture.privateReplies]), /recover/i);
});

test('uncertain platform delivery is not retried and points to the GAIA conversation', async (t) => {
  const fixture = await interactiveFixture(t);
  const capture = captureResponder();
  const context = fixture.service.context(fixture.session, reference, capture.responder);

  capture.failDelivery();
  await context.chat('fixture');
  assert.equal(capture.delivered.length, 1);
  assert.match(capture.edits.at(-1)?.text ?? '', /could not deliver.*Check the conversation/);
  assert.deepEqual(
    capture.edits.at(-1)?.buttons?.map((button) => button.label),
    ['Open in GAIA'],
  );
  assert.equal(fixture.requests.filter((request) => request.path.endsWith('/result')).length, 1);
});

test('a second stream interruption stops reconnecting and keeps Stop and the conversation link', async (t) => {
  const fixture = await interactiveFixture(t, 'interrupted', { closeResumedStream: true });
  const capture = captureResponder();
  const context = fixture.service.context(fixture.session, reference, capture.responder);

  await context.chat('A prompt whose connection keeps failing');

  assert.equal(capture.posted.length, 1);
  assert.equal(capture.delivered.length, 0);
  assert.equal(fixture.requests.filter((request) => request.path.endsWith('/events')).length, 2);
  assert.match(capture.edits.at(-1)?.text ?? '', /lost the connection.*Check the conversation/);
  assert.deepEqual(
    capture.edits.at(-1)?.buttons?.map((button) => button.label),
    ['Stop', 'Open in GAIA'],
  );
  assert.equal(
    fixture.requests.filter(
      (request) => request.path.endsWith('/runs') && request.method === 'POST',
    ).length,
    1,
  );
});

for (const detail of ['missing', 'collapsed'] as const) {
  test(`approval with ${detail} display arguments requires review in GAIA`, async (t) => {
    const fixture = await interactiveFixture(t, 'approval');
    const call = fixture.approval.gatedToolCalls[0];

    if (detail === 'missing') call.displayArguments = undefined;
    else
      call.displayArguments!.collapsed.push({ path: '$.payload', reason: 'tool_display_policy' });

    const capture = captureResponder(true);

    await fixture.service.context(fixture.session, reference, capture.responder).chat('fixture');

    const panel = capture.privateReplies.at(-1);

    assert.ok(!panel?.buttons?.some((button) => button.label === 'Approve'));
    assert.ok(panel?.buttons?.some((button) => button.label === 'Reject'));
    assert.ok(panel?.buttons?.some((button) => button.label === 'Open in GAIA'));
    assert.equal(fixture.requests.filter((request) => request.path.endsWith('/approve')).length, 0);
  });
}

test('controls cannot operate on a Run from a different conversation', async (t) => {
  const fixture = await interactiveFixture(t);
  const capture = captureResponder();
  const context = fixture.service.context(fixture.session, reference, capture.responder);

  await fixture.service.command(context, 'stop', 'run-other');
  assert.match(capture.privateReplies.at(-1)?.text ?? '', /different conversation/);
  assert.equal(fixture.requests.filter((request) => request.path.endsWith('/cancel')).length, 0);
});

for (const status of ['failed', 'cancelled'] as const) {
  test(`checking a ${status} Run reports its state without starting a listener`, async (t) => {
    const fixture = await interactiveFixture(t);
    const capture = captureResponder();

    fixture.run.status = status;

    const context = fixture.service.context(fixture.session, reference, capture.responder);

    await fixture.service.command(context, 'status');

    assert.equal(capture.posted.length, 0);
    assert.match(capture.privateReplies.at(-1)?.text ?? '', new RegExp(status));
    assert.equal(fixture.requests.filter((request) => request.path.endsWith('/events')).length, 0);
  });
}

test('complete model listing, validated selection and context confirmation use delegated APIs', async (t) => {
  const fixture = await interactiveFixture(t);
  const capture = captureResponder(true);
  const context = fixture.service.context(fixture.session, reference, capture.responder);

  await fixture.service.command(context, 'models');

  const list = capture.privateReplies.at(-1);

  assert.match(list?.text ?? '', /Available models \(12\)/);
  assert.equal(list?.buttons, undefined);

  for (let index = 0; index < 12; index++) {
    assert.ok(list?.text.split('\n').includes(`provider/model-${index}`));
  }

  await fixture.service.command(context, 'model', 'provider/model-10');
  assert.deepEqual(fixture.requests.find((request) => request.path.endsWith('/model'))?.body, {
    model: 'provider/model-10',
  });
  await fixture.service.command(context, 'model', 'not-available');
  assert.match(capture.privateReplies.at(-1)?.text ?? '', /not available/);

  await fixture.service.command(context, 'clear');
  const clear = capture.privateReplies
    .at(-1)
    ?.buttons?.find((button) => button.label === 'Clear context');

  assert.ok(clear?.actionId);
  await fixture.service.action(
    clear.actionId,
    'discord',
    fixture.session.providerUserId,
    capture.responder,
  );
  assert.equal(fixture.requests.filter((request) => request.path.endsWith('/clear')).length, 0);
  assert.match(capture.privateReplies.at(-1)?.text ?? '', /Stop the active request/);
  fixture.complete();
  await fixture.service.action(
    clear.actionId,
    'discord',
    fixture.session.providerUserId,
    capture.responder,
  );
  assert.equal(fixture.requests.filter((request) => request.path.endsWith('/clear')).length, 1);
});

test('oversized approval details require the full GAIA client instead of a truncated approval', async (t) => {
  const fixture = await interactiveFixture(t, 'approval');
  fixture.approval.summary = 'Long action detail '.repeat(200);
  const capture = captureResponder(true);

  await fixture.service.context(fixture.session, reference, capture.responder).chat('fixture');
  const panel = capture.privateReplies.at(-1);

  assert.ok(panel?.buttons?.some((button) => button.label === 'Reject'));
  assert.ok(!panel?.buttons?.some((button) => button.label === 'Approve'));
  assert.match(panel?.text ?? '', /complete request/);
});
