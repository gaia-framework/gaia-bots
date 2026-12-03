import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import test, { type TestContext } from 'node:test';
import { TelegramBot } from '../../../src/bots/telegram/TelegramBot.js';
import { TelegramPollingClient } from '../../../src/bots/telegram/services/TelegramPollingClient.js';

interface FixtureOptions {
  status?: number;
  retryAfter?: number;
  persistent?: boolean;
  stall?: boolean;
}

async function startupFixture(t: TestContext, options: FixtureOptions) {
  let polls = 0;
  let deliveryConnections = 0;
  let onFailure!: () => void;
  let onRequest!: () => void;
  let onClose!: () => void;
  const failed = new Promise<void>(resolve => { onFailure = resolve; });
  const requested = new Promise<void>(resolve => { onRequest = resolve; });
  const closed = new Promise<void>(resolve => { onClose = resolve; });
  const server = createServer((request, response) => {
    response.setHeader('content-type', 'application/json');
    // Avoid undici keep-alive timers competing with the mocked polling clock.
    response.setHeader('connection', 'close');

    if (!request.url?.endsWith('/getUpdates')) {
      response.end(JSON.stringify({ ok: true, result: { id: 123, is_bot: true, first_name: 'Fixture' } }));
      return;
    }

    polls++;
    response.once('close', onClose);
    onRequest();

    if (options.stall) return;

    const status = options.status && (polls === 1 || options.persistent) ? options.status : 200;

    response.statusCode = status;
    response.end(JSON.stringify(status === 200 ? { ok: true, result: [] } : {
      ok: false,
      error_code: status,
      description: 'private fixture failure',
      ...(options.retryAfter ? { parameters: { retry_after: options.retryAfter } } : {}),
    }));
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const address = server.address();

  assert.ok(address && typeof address !== 'string');

  const logger = { info() { }, debug() { }, error() { }, warn() { onFailure(); } };
  const client = new TelegramPollingClient('fixture-token', logger, {
    apiRoot: `http://127.0.0.1:${address.port}`,
  });
  const bot = new TelegramBot(
    {} as never,
    { getTelegramMenuCommands: () => [] } as never,
    { getBot: () => client } as never,
    logger,
    {} as never,
    { connect() { deliveryConnections++; }, disconnect() { } } as never,
  );

  t.after(async () => {
    await bot.stop();
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  return {
    bot,
    client,
    failed,
    requested,
    closed,
    polls: () => polls,
    connections: () => deliveryConnections,
  };
}

for (const [status, delay] of [[409, 30_000], [429, 5_000], [503, 1_000]] as const) {
  test(`Telegram startup recovers from HTTP ${status} before registering delivery`, { timeout: 5_000 }, async t => {
    const fixture = await startupFixture(t, { status, retryAfter: status === 429 ? 5 : undefined });

    t.mock.timers.enable({ apis: ['setTimeout'] });

    let ready = false;
    const startup = fixture.bot.start().then(() => { ready = true; });

    await fixture.failed;

    let duplicateReady = false;
    const duplicate = fixture.client.startPolling({ restart: false }).then(() => { duplicateReady = true; });

    t.mock.timers.tick(delay - 1);
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(ready, false);
    assert.equal(duplicateReady, false);
    assert.equal(fixture.polls(), 1);
    assert.equal(fixture.connections(), 0);

    t.mock.timers.tick(1);
    await Promise.all([startup, duplicate]);

    assert.equal(fixture.polls(), 2);
    assert.equal(fixture.connections(), 1);

    await fixture.bot.stop();
    t.mock.timers.tick(120_000);
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(fixture.polls(), 2);
    assert.equal(fixture.client.isPolling(), false);
  });
}

for (const status of [401, 403]) {
  test(`Telegram startup rejects HTTP ${status} without retrying`, { timeout: 5_000 }, async t => {
    const fixture = await startupFixture(t, { status });

    t.mock.timers.enable({ apis: ['setTimeout'] });

    await assert.rejects(fixture.bot.start(), /initial polling rejected/);
    t.mock.timers.tick(120_000);
    await new Promise(resolve => setImmediate(resolve));

    assert.equal(fixture.polls(), 1);
    assert.equal(fixture.connections(), 0);
    assert.equal(fixture.client.isPolling(), false);
  });
}

test('Telegram startup deadline bounds a long retry_after and clears pending retries', { timeout: 5_000 }, async t => {
  const fixture = await startupFixture(t, { status: 429, retryAfter: 120, persistent: true });

  t.mock.timers.enable({ apis: ['setTimeout'] });

  const startup = assert.rejects(fixture.bot.start(), /initial polling timed out/);

  await fixture.failed;
  t.mock.timers.tick(90_000);
  await startup;
  t.mock.timers.tick(120_000);
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(fixture.polls(), 1);
  assert.equal(fixture.connections(), 0);
  assert.equal(fixture.client.isPolling(), false);
});

test('Telegram startup deadline cancels a stalled initial HTTP request', { timeout: 5_000 }, async t => {
  const fixture = await startupFixture(t, { stall: true });

  t.mock.timers.enable({ apis: ['setTimeout'] });

  const startup = assert.rejects(fixture.bot.start(), /initial polling timed out/);

  await fixture.requested;
  t.mock.timers.tick(90_000);
  await startup;
  await fixture.closed;

  assert.equal(fixture.polls(), 1);
  assert.equal(fixture.connections(), 0);
  assert.equal(fixture.client.isPolling(), false);
});

test('Telegram shutdown cancels startup during conflict backoff without a late retry', { timeout: 5_000 }, async t => {
  const fixture = await startupFixture(t, { status: 409, persistent: true });

  t.mock.timers.enable({ apis: ['setTimeout'] });

  const startup = assert.rejects(fixture.bot.start(), /stopped before startup completed/);

  await fixture.failed;
  await fixture.bot.stop();
  await startup;
  t.mock.timers.tick(120_000);
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(fixture.polls(), 1);
  assert.equal(fixture.connections(), 0);
  assert.equal(fixture.client.isPolling(), false);
  assert.equal(fixture.client.listenerCount('message'), 0);
});

for (const phase of ['identity', 'poll'] as const) {
  test(`Telegram shutdown fences a late ${phase} response before polling or delivery registration`, async () => {
    let release!: () => void;
    let onWaiting!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const waiting = new Promise<void>(resolve => { onWaiting = resolve; });
    let polls = 0;
    let connections = 0;
    const client = Object.assign(new EventEmitter(), {
      api: {
        async getMe() {
          if (phase === 'identity') {
            onWaiting();
            await blocked;
          }
        },
      },
      async startPolling() {
        polls++;

        if (phase === 'poll') {
          onWaiting();
          await blocked;
        }
      },
      async stopPolling() { },
    });
    const logger = { info() { }, warn() { }, error() { }, debug() { } };
    const bot = new TelegramBot(
      {} as never,
      { getTelegramMenuCommands: () => [] } as never,
      { getBot: () => client } as never,
      logger,
      {} as never,
      { connect() { connections++; }, disconnect() { } } as never,
    );
    const startup = assert.rejects(bot.start(), { name: 'AbortError' });

    await waiting;
    await bot.stop();
    release();
    await startup;

    assert.equal(polls, phase === 'poll' ? 1 : 0);
    assert.equal(connections, 0);
    assert.equal(client.listenerCount('message'), 0);
  });
}
