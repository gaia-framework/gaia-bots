import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthService } from '../../../src/services/AuthService.js';
import type { LoggerService } from '../../../src/services/interfaces/LoggerService.js';

const logger: LoggerService = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  debug: () => undefined,
};

test('deduplicates concurrent exchanges and serves the delegated token by canonical user', async () => {
  const originalFetch = global.fetch;
  let calls = 0;
  global.fetch = async () => {
    calls += 1;
    await new Promise(resolve => setTimeout(resolve, 10));
    return new Response(JSON.stringify({
      linked: true,
      user: { id: 'user-1' },
      access_token: 'delegated',
      expires_in: 900,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const service = new AuthService(logger);
    const [first, second] = await Promise.all([
      service.exchangeExternalUser('discord', 'external-1'),
      service.exchangeExternalUser('discord', 'external-1'),
    ]);
    assert.equal(calls, 1);
    assert.equal(first?.userId, 'user-1');
    assert.equal(second?.accessToken, 'delegated');
    assert.equal((await service.getAccessToken(first!)).access_token, 'delegated');
  } finally {
    global.fetch = originalFetch;
  }
});

test('does not create a delegated session for an unlinked identity or arbitrary user id', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => new Response(JSON.stringify({ linked: false }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
  try {
    const service = new AuthService(logger);
    assert.equal(await service.exchangeExternalUser('telegram', 'external-2'), null);
    await assert.rejects(service.getAccessToken({
      userId: 'arbitrary-user', provider: 'telegram', providerUserId: 'unknown',
      accessToken: 'expired', expiresAt: 0,
    }), /external identity is no longer linked/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('keeps service authentication failures distinct from unlinked identities', async () => {
  const originalFetch = global.fetch;
  const errors: Array<{ message: string; metadata?: unknown }> = [];
  global.fetch = async () => new Response(JSON.stringify({
    code: 'forbidden',
    message: 'Forbidden',
  }), {
    status: 403,
    headers: { 'Content-Type': 'application/json' },
  });

  try {
    const service = new AuthService({
      ...logger,
      error: (message, metadata) => errors.push({ message, metadata }),
    });

    await assert.rejects(
      service.exchangeExternalUser('discord', 'external-1'),
      /GAIA external session exchange failed/,
    );
    assert.deepEqual(errors, [{
      message: '[BotAuth] External session exchange failed',
      metadata: { provider: 'discord', status: 403 },
    }]);
  } finally {
    global.fetch = originalFetch;
  }
});

test('re-exchanges once when an authenticated operation returns 401', async () => {
  const originalFetch = global.fetch;
  let exchanges = 0;
  global.fetch = async () => {
    exchanges += 1;
    return new Response(JSON.stringify({
      linked: true, user: { id: 'user-1' }, access_token: `token-${exchanges}`, expires_in: 900,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const service = new AuthService(logger);
    const session = await service.exchangeExternalUser('slack', 'external-3');
    assert.ok(session);
    let operations = 0;
    const result = await service.withAccessToken(session, async token => {
      operations += 1;
      if (operations === 1) throw Object.assign(new Error('unauthorized'), { status: 401 });
      return token;
    });
    assert.equal(result, 'token-2');
    assert.equal(exchanges, 2);
    assert.equal(operations, 2);
  } finally {
    global.fetch = originalFetch;
  }
});

test('keeps refresh authority bound to the originating provider identity', async () => {
  const originalFetch = global.fetch;
  const requestedProviders: string[] = [];
  global.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { provider: string; providerUserId: string };
    requestedProviders.push(`${body.provider}:${body.providerUserId}`);
    return new Response(JSON.stringify({
      linked: true,
      user: { id: 'same-user' },
      access_token: `${body.provider}-token`,
      expires_in: 900,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const service = new AuthService(logger);
    const discord = await service.exchangeExternalUser('discord', 'discord-user');
    const slack = await service.exchangeExternalUser('slack', 'slack-user');
    assert.ok(discord);
    assert.ok(slack);

    service.invalidateAccessToken(discord);
    assert.equal((await service.getAccessToken(discord)).access_token, 'discord-token');
    assert.equal((await service.getAccessToken(slack)).access_token, 'slack-token');
    assert.deepEqual(requestedProviders, [
      'discord:discord-user',
      'slack:slack-user',
      'discord:discord-user',
    ]);
  } finally {
    global.fetch = originalFetch;
  }
});

test('a 401 refreshes the caller session after the bounded cache evicts it', async () => {
  const originalFetch = global.fetch;
  let exchanges = 0;
  global.fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body)) as { providerUserId: string };
    return Response.json({ linked: true, user: { id: body.providerUserId }, access_token: `token-${++exchanges}`, expires_in: 900 });
  };
  try {
    const service = new AuthService(logger);
    const evicted = await service.exchangeExternalUser('discord', 'first-user');
    assert.ok(evicted);
    for (let index = 0; index < 1000; index++) await service.exchangeExternalUser('discord', `other-user-${index}`);
    const tokens: string[] = [];
    const result = await service.withAccessToken(evicted, async token => {
      tokens.push(token);
      if (tokens.length === 1) throw { status: 401 };
      return 'refreshed';
    });
    assert.equal(result, 'refreshed');
    assert.deepEqual(tokens, ['token-1', 'token-1002']);
    assert.equal(exchanges, 1002);
    assert.equal(evicted.expiresAt, 0);
  } finally { global.fetch = originalFetch; }
});
