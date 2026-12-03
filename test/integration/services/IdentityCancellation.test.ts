import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';

for (const operation of ['createClaimToken', 'createUnlinkToken', 'exchangeSession'] as const) {
  for (const status of [400, 503]) {
    test(`published SDK ${operation} preserves cancellation during an incomplete HTTP ${status} body`, { timeout: 5_000 }, async t => {
      let requests = 0;
      let onClose!: () => void;
      const closed = new Promise<void>(resolve => { onClose = resolve; });
      const controller = new AbortController();
      const server = createServer((request, response) => {
        requests++;
        request.resume();
        response.once('close', onClose);
        response.writeHead(status, { 'content-type': 'application/json' });
        response.write('{');
      });

      server.listen(0, '127.0.0.1');
      await once(server, 'listening');

      t.after(() => {
        server.closeAllConnections();
        server.close();
      });

      const address = server.address();

      assert.ok(address && typeof address !== 'string');

      const realFetch = globalThis.fetch;

      t.mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
        const response = await realFetch(...args);

        assert.equal(response.status, status);
        setImmediate(() => controller.abort());

        return response;
      });

      const sdk = new GaiaFrameworkClient({ endpoint: `http://127.0.0.1:${address.port}/api/v1` });

      await assert.rejects(sdk.externalIdentities[operation](
        { provider: 'slack', providerUserId: 'fixture-user' },
        { signal: controller.signal },
      ), error => {
        assert.equal(error, controller.signal.reason);
        return true;
      });
      await closed;

      assert.equal(requests, 1);
    });
  }
}
