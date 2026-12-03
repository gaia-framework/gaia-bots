import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { TelegramPollingClient } from '../../../src/bots/telegram/services/TelegramPollingClient.js';

const logger = { info() { }, warn() { }, error() { }, debug() { } };

test('real Telegram polling delays a failed request, recovers, and delivers updates', { timeout: 7000 }, async t => {
  const polledAt: number[] = [];
  let recovered!: () => void;
  let delivered!: () => void;
  let recoveryMetadata: unknown;
  const recovery = new Promise<void>(resolve => { recovered = resolve; });
  const delivery = new Promise<void>(resolve => { delivered = resolve; });
  const server = createServer((_request, response) => {
    polledAt.push(Date.now());
    response.writeHead(polledAt.length <= 2 ? 503 : 200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(polledAt.length <= 2
      ? { ok: false, error_code: 503, description: 'private fixture detail' }
      : { ok: true, result: [{ update_id: 1, message: { message_id: 1, date: 1, chat: { id: 1, type: 'private' }, text: 'fixture' } }] }));
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const address = server.address();

  assert.ok(address && typeof address !== 'string');

  const warnings: unknown[] = [];
  const stderr: string[] = [];

  t.mock.method(process.stderr, 'write', (chunk: string | Uint8Array) => {
    stderr.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString());
    return true;
  });

  const client = new TelegramPollingClient('fixture-token', {
    ...logger,
    warn(message, metadata) { warnings.push({ message, metadata }); },
    info(message, metadata) {
      if (message.includes('Polling recovered')) {
        recoveryMetadata = metadata;
        recovered();
      }
    },
  }, { apiRoot: `http://127.0.0.1:${address.port}` });

  t.after(async () => {
    await client.stopPolling({ cancel: true });
    server.closeAllConnections();
    server.close();
  });
  client.once('message', () => delivered());

  assert.equal(client.isPolling(), false);
  assert.equal(client.listenerCount('polling_error'), 0);
  await client.startPolling({ restart: false });
  await recovery;
  await delivery;
  await client.stopPolling({ cancel: true });

  assert.ok(polledAt[1] - polledAt[0] >= 900);
  assert.ok(polledAt[2] - polledAt[1] >= 1900);
  assert.equal(warnings.length, 1);
  assert.ok(!JSON.stringify(warnings).includes('private fixture detail'));
  assert.ok(!JSON.stringify(warnings).includes('fixture-token'));
  assert.deepEqual(stderr, []);
  assert.equal((recoveryMetadata as { failures: number }).failures, 2);
  assert.equal((recoveryMetadata as { suppressedFailures: number }).suppressedFailures, 1);
});

test('stopPolling cancels the real in-flight request without treating shutdown as an outage', { timeout: 5000 }, async t => {
  let received!: () => void;
  let closed!: () => void;
  const requested = new Promise<void>(resolve => { received = resolve; });
  const disconnected = new Promise<void>(resolve => { closed = resolve; });
  const server = createServer((_request, response) => {
    response.once('close', () => closed());
    received();
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const address = server.address();

  assert.ok(address && typeof address !== 'string');

  const warnings: unknown[] = [];
  const client = new TelegramPollingClient('fixture-token', {
    ...logger, warn(message) { warnings.push(message); },
  }, { apiRoot: `http://127.0.0.1:${address.port}` });

  t.after(async () => {
    await client.stopPolling({ cancel: true });
    server.closeAllConnections();
    server.close();
  });

  const startup = assert.rejects(client.startPolling({ restart: false }), /stopped before startup completed/);
  await requested;
  await client.stopPolling({ cancel: true });
  await disconnected;
  await startup;

  assert.equal(client.isPolling(), false);
  assert.deepEqual(warnings, []);
});


test('polling restart retains the update offset and stop clears a pending retry', { timeout: 7000 }, async t => {
  const offsets: number[] = [];
  let fail = false;
  const server = createServer((request, response) => {
    let body = '';

    request.on('data', chunk => { body += chunk; });
    request.on('end', () => {
      offsets.push(Number(new URLSearchParams(body).get('offset')));
      response.writeHead(fail ? 503 : 200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(fail
        ? { ok: false, error_code: 503, description: 'fixture failure' }
        : { ok: true, result: [{ update_id: 41 }] }));
    });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const address = server.address();

  assert.ok(address && typeof address !== 'string');

  const client = new TelegramPollingClient('fixture-token', logger, {
    apiRoot: `http://127.0.0.1:${address.port}`,
  });

  t.after(async () => {
    await client.stopPolling({ cancel: true });
    server.closeAllConnections();
    server.close();
  });

  await client.startPolling({ restart: false });
  await client.startPolling({ restart: false });
  assert.deepEqual(offsets, [0]);
  await client.stopPolling({ cancel: true });
  await client.startPolling({ restart: false });
  assert.deepEqual(offsets, [0, 42]);
  await client.stopPolling({ cancel: true });

  fail = true;

  const startup = assert.rejects(client.startPolling({ restart: false }), /stopped before startup completed/);

  await new Promise<void>(resolve => client.once('polling_error', () => resolve()));
  await client.stopPolling({ cancel: true });
  await startup;
  await new Promise(resolve => setTimeout(resolve, 1100));

  assert.deepEqual(offsets, [0, 42, 42]);
  assert.equal(client.isPolling(), false);
});
