import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import { ExternalIdentityLinkService } from '../../../src/services/ExternalIdentityLinkService.js';
import type { LoggerService } from '../../../src/services/interfaces/LoggerService.js';

function createService() {
  const logs: Array<{ message: string; metadata: unknown }> = [];
  const logger: LoggerService = {
    info: () => undefined, warn: () => undefined, debug: () => undefined,
    error: (message, metadata) => { logs.push({ message, metadata }); },
  };
  const client = new GaiaFrameworkClient({
    endpoint: 'https://backend.invalid/api/v1',
    auth: { credential: { apiKey: 'sk-gaia-test-secret' } },
  });
  return { service: new ExternalIdentityLinkService(logger, client), logs };
}

const failures = [
  [400, 'invalid_token_request'],
  [401, 'bot_authentication_rejected'],
  [403, 'bot_authorization_denied'],
  [404, 'token_endpoint_not_found'],
  [429, 'token_request_rate_limited'],
  [503, 'backend_token_failure'],
] as const;

for (const operation of ['claim', 'unlink'] as const) {
  for (const [status, reason] of failures) {
    test(`${operation} logs a safe actionable diagnostic for HTTP ${status}`, async () => {
      const originalFetch = global.fetch;
      const sensitive = 'sk-gaia-secret claimToken=private providerUserId=private';
      global.fetch = async () => new Response(JSON.stringify({ error: sensitive, details: sensitive }), {
        status, headers: { 'Content-Type': 'application/json' },
      });
      try {
        const { service, logs } = createService();
        const request = operation === 'claim'
          ? service.createClaimUrl('discord', 'private-user-id', 'private-username')
          : service.createUnlinkUrl('discord', 'private-user-id', 'private-username');
        await assert.rejects(request, new RegExp(`^Error: Failed to create discord (link|unlink) URL$`));
        assert.equal(logs.length, 1);
        assert.deepEqual(logs[0].metadata, { provider: 'discord', operation, status, reason });
        const serialized = JSON.stringify(logs);
        assert.ok(!serialized.includes(sensitive));
        assert.ok(!serialized.includes('private-user'));
        assert.ok(!serialized.includes('sk-gaia-test-secret'));
        if (status === 401) assert.match(logs[0].message, /GAIA_FRAMEWORK_API_KEY.*invalid.*backend\/database/);
        if (status === 403) assert.match(logs[0].message, /Bot Service.*bot:create-link-token/);
      } finally { global.fetch = originalFetch; }
    });
  }
}

test('does not expose raw transport errors or misclassify them as invalid credentials', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => { throw new TypeError('fetch failed with sk-gaia-private-secret'); };
  try {
    const { service, logs } = createService();
    await assert.rejects(service.createClaimUrl('discord', 'private-user'));
    assert.deepEqual(logs[0].metadata, {
      provider: 'discord', operation: 'claim', status: undefined, reason: 'token_request_failed',
    });
    assert.ok(!JSON.stringify(logs).includes('sk-gaia-private-secret'));
  } finally { global.fetch = originalFetch; }
});

test('successful claim and unlink responses remain unchanged and do not log tokens', async () => {
  const originalFetch = global.fetch;
  const claim = { provider: 'discord', claimToken: 'private', expiresAt: '2026-09-06T19:00:00Z', claimUrl: 'https://gaia.invalid/login?claimToken=private' };
  const unlink = { provider: 'discord', unlinkToken: 'private', expiresAt: '2026-09-06T19:00:00Z', unlinkUrl: 'https://gaia.invalid/login?unlinkToken=private' };
  global.fetch = async (input) => new Response(JSON.stringify(String(input).includes('external-unlink-tokens') ? unlink : claim), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  });
  try {
    const { service, logs } = createService();
    assert.deepEqual(await service.createClaimUrl('discord', 'private-user'), claim);
    assert.deepEqual(await service.createUnlinkUrl('discord', 'private-user'), unlink);
    assert.deepEqual(logs, []);
  } finally { global.fetch = originalFetch; }
});
