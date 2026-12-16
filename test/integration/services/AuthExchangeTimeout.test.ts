import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { AuthService, EXTERNAL_SESSION_TIMEOUT_MS } from '../../../src/services/AuthService.js';
import { config } from '../../../src/config/config.js';

for (const stall of ['headers', 'body'] as const) {
  test(`session exchange cancels stalled ${stall}, releases deduplication, and permits a later retry`, { timeout: 10_000 }, async t => {
    const deadline = new AbortController();
    let requests = 0;
    const server = createServer((_request, response) => {
      requests++;

      if (requests === 1) {
        if (stall === 'body') {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.write('{"linked":');
        } else {
          deadline.abort();
        }

        return;
      }

      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ linked: true, user: { id: 'linked-user' }, access_token: 'fixture-token', expires_in: 900 }));
    });

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const address = server.address();

    assert.ok(address && typeof address !== 'string');

    const original = { ...config };
    const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
    const deadlines: number[] = [];
    const errors: unknown[] = [];

    t.after(() => {
      Object.assign(config, original);
      server.closeAllConnections();
      server.close();
    });
    t.mock.method(AbortSignal, 'timeout', (milliseconds: number) => {
      deadlines.push(milliseconds);
      return deadlines.length === 1 ? deadline.signal : nativeTimeout(milliseconds);
    });
    if (stall === 'body') {
      const realFetch = globalThis.fetch;

      t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
        const response = await realFetch(...args);

        // Let the caller begin reading the incomplete body before triggering the deadline.
        setImmediate(() => deadline.abort());
        return response;
      }, { times: 1 });
    }
    config.gaiaFrameworkApiBaseUrl = `http://127.0.0.1:${address.port}`;
    config.gaiaFrameworkApiBasePath = '/api/v1';

    const service = new AuthService({
      info() { }, warn() { }, debug() { },
      error(message, metadata) { errors.push({ message, metadata }); },
    });
    const [first, second] = await Promise.allSettled([
      service.exchangeExternalUser('discord', 'fixture-user'),
      service.exchangeExternalUser('discord', 'fixture-user'),
    ]);

    assert.equal(requests, 1);
    assert.deepEqual(deadlines, [EXTERNAL_SESSION_TIMEOUT_MS]);
    assert.equal(first.status, 'rejected');
    assert.equal(second.status, 'rejected');
    assert.match(first.status === 'rejected' ? String(first.reason) : '', /exchange timed out/);
    assert.equal(errors.length, 1);

    const retry = await service.exchangeExternalUser('discord', 'fixture-user');

    assert.equal(retry?.userId, 'linked-user');
    assert.equal(requests, 2);
    assert.deepEqual(deadlines, [EXTERNAL_SESSION_TIMEOUT_MS, EXTERNAL_SESSION_TIMEOUT_MS]);
    assert.ok(!JSON.stringify(errors).includes('fixture-token'));
  });
}
