import assert from 'node:assert/strict';
import test from 'node:test';
import type { Message } from 'node-telegram-bot-api';
import { createTelegramMessageFixture } from './fixtures/TelegramMessageFixture.js';

function message(text = 'Hello from Telegram'): Message {
  return {
    message_id: 1,
    date: 1,
    chat: { id: 456, type: 'private' },
    from: { id: 123, is_bot: false, first_name: 'Fixture User', username: 'fixture-user' },
    text,
  };
}

test('linked Telegram users dispatch a Run using their delegated GAIA identity without manual lists', { timeout: 10_000 }, async t => {
  const fixture = await createTelegramMessageFixture(t);

  await fixture.emit(message('/chat Hello from Telegram'));

  const exchange = fixture.requests[0];
  const conversation = fixture.requests.find(request => request.url.pathname === '/api/v1/conversations');
  const run = fixture.requests.find(request => request.url.pathname === '/api/v1/runs');

  assert.equal(exchange.url.pathname, '/api/v1/auth/external-session-exchanges');
  assert.deepEqual(exchange.body, { provider: 'telegram', providerUserId: '123' });
  assert.equal(exchange.headers['x-api-key'], 'fixture-bot-service-key');
  assert.equal(conversation?.url.searchParams.get('source'), 'telegram');
  assert.equal(conversation?.url.searchParams.get('sourceConversationId'), '456');
  assert.deepEqual(run?.body, {
    conversationId: 'conversation-fixture',
    content: [{ type: 'text', text: 'Hello from Telegram' }],
  });
  assert.ok(fixture.requests.slice(1).every(request => request.headers.authorization === 'Bearer delegated-123'));
  assert.deepEqual(fixture.typing, ['456']);
  assert.deepEqual(fixture.sent, [{ chatId: '456', text: 'Fixture response' }]);
});

for (const typingFailure of ['rejected', 'pending', 'synchronous'] as const) {
  test(`linked Telegram chat dispatches when its typing indicator is ${typingFailure}`, { timeout: 5_000 }, async t => {
    const fixture = await createTelegramMessageFixture(t, { typingFailure });

    await fixture.emit(message());

    assert.equal(fixture.requests.filter(request => request.url.pathname === '/api/v1/runs').length, 1);
    assert.deepEqual(fixture.typing, ['456']);
    assert.deepEqual(fixture.sent, [{ chatId: '456', text: 'Fixture response' }]);
    assert.ok(fixture.requests.slice(1).every(request => request.headers.authorization === 'Bearer delegated-123'));
  });
}

for (const photo of [false, true]) {
  test(`unlinked Telegram users receive linking instructions before command/media processing; photo=${photo}`, { timeout: 10_000 }, async t => {
    const fixture = await createTelegramMessageFixture(t, { linked: false });
    const input = message();

    if (photo) {
      delete input.text;
      input.photo = [{ file_id: 'fixture-photo', file_unique_id: 'fixture-photo', width: 64, height: 64 }];
    }

    await fixture.emit(input);

    assert.equal(fixture.requests.length, 1);
    assert.equal(fixture.requests[0].url.pathname, '/api/v1/auth/external-session-exchanges');
    assert.deepEqual(fixture.sent, [{
      chatId: '456',
      text: 'Your Telegram account is not linked to a GAIA account yet. Send /link in a private chat with this bot to connect your GAIA account, then try again.',
    }]);
    assert.deepEqual(fixture.typing, []);
    assert.equal(fixture.download.mock.callCount(), 0);
  });
}

for (const command of ['/link', '!link', '/link@fixture_bot']) {
  test(`Telegram ${command} creates a GAIA claim URL before account linking`, { timeout: 10_000 }, async t => {
    const fixture = await createTelegramMessageFixture(t, { linked: false });

    await fixture.emit(message(command));

    assert.equal(fixture.requests.length, 1);
    assert.equal(fixture.requests[0].url.pathname, '/api/v1/auth/external-link-tokens');
    assert.equal(fixture.requests[0].headers['x-api-key'], 'fixture-bot-service-key');
    assert.deepEqual(fixture.requests[0].body, {
      provider: 'telegram', providerUserId: '123', providerUsername: 'fixture-user',
    });
    assert.match(fixture.sent[0].text, /https:\/\/gaia\.example\.test\/link\/fixture-only/);
    assert.deepEqual(fixture.typing, []);
  });
}

test('bare Telegram link text does not bypass the account-linking check', { timeout: 10_000 }, async t => {
  const fixture = await createTelegramMessageFixture(t, { linked: false });

  await fixture.emit(message('link'));

  assert.equal(fixture.requests.length, 1);
  assert.equal(fixture.requests[0].url.pathname, '/api/v1/auth/external-session-exchanges');
  assert.match(fixture.sent[0].text, /not linked/);
});

test('Telegram exchange failures fail closed with a bounded notice and no Run', { timeout: 10_000 }, async t => {
  const fixture = await createTelegramMessageFixture(t, { failExchange: true });

  await fixture.emit(message());

  assert.equal(fixture.requests.length, 1);
  assert.deepEqual(fixture.sent, [{ chatId: '456', text: 'GAIA could not process that request. Please try again.' }]);
  assert.deepEqual(fixture.typing, []);
});

test('Telegram rechecks account linking on the next message after a link is removed', { timeout: 10_000 }, async t => {
  const fixture = await createTelegramMessageFixture(t);

  await fixture.emit(message());
  fixture.setLinked(false);
  await fixture.emit({ ...message(), message_id: 2 });

  assert.equal(fixture.requests.filter(request => request.url.pathname === '/api/v1/auth/external-session-exchanges').length, 2);
  assert.equal(fixture.requests.filter(request => request.url.pathname === '/api/v1/runs').length, 1);
  assert.equal(fixture.sent[0].text, 'Fixture response');
  assert.match(fixture.sent[1].text, /not linked/);
});

for (const sender of ['missing', 'bot'] as const) {
  test(`Telegram ignores ${sender} senders before linking or chat dispatch`, { timeout: 10_000 }, async t => {
    const fixture = await createTelegramMessageFixture(t);
    const input = message('/link');

    if (sender === 'missing') delete input.from;
    else input.from!.is_bot = true;

    await fixture.emit(input, false);

    assert.deepEqual(fixture.requests, []);
    assert.deepEqual(fixture.sent, []);
    assert.deepEqual(fixture.typing, []);
  });
}


for (const type of ['group', 'supergroup', 'channel'] as const) {
  test(`Telegram ${type} linking directs users to a private chat without minting a token`, async t => {
    const fixture = await createTelegramMessageFixture(t, { linked: false });

    await fixture.emit({ ...message('/link'), chat: { id: -456, type, title: 'Fixture shared chat' } });

    assert.deepEqual(fixture.requests, []);
    assert.deepEqual(fixture.sent, [{
      chatId: '-456',
      text: 'Send /link in a private chat with this bot to link your GAIA account.',
    }]);
  });
}
