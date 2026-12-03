import 'reflect-metadata';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { ChatInputCommandInteraction, Client, Events, MessageFlags } from 'discord.js';
import { DiscordBot } from '../../../src/bots/discord/DiscordBot.js';
import { DiscordInteractionCommandDispatcher } from '../../../src/bots/discord/dispatchers/DiscordInteractionCommandDispatcher.js';
import { DiscordCommandInteractionHandler } from '../../../src/bots/discord/handlers/interactions/DiscordCommandInteractionHandler.js';
import { DiscordInteractionHandler } from '../../../src/bots/discord/handlers/interactions/DiscordInteractionHandler.js';
import { DiscordMediator } from '../../../src/bots/discord/mediators/DiscordMediator.js';
import { config } from '../../../src/config/config.js';
import { MediatorFactory } from '../../../src/factories/MediatorFactory.js';
import { AuthService } from '../../../src/services/AuthService.js';
import { UserService } from '../../../src/services/UserService.js';
import type { BotUserSession } from '../../../src/services/AuthService.js';

const logger = { info() { }, warn() { }, error() { }, debug() { } };

interface FixtureOptions {
  delayMs?: number;
  linked?: boolean;
  failExchange?: boolean;
  failCommand?: boolean;
  failDelete?: boolean;
  failAck?: boolean;
  outputText?: string;
  outputContent?: readonly { type: 'text' | 'image'; text?: string; url?: string }[];
  failFollowUpAt?: number;
  failNotice?: boolean;
}

async function fixture(t: TestContext, options: FixtureOptions = {}) {
  const requests: { method: string; path: string; body: Record<string, unknown> }[] = [];
  const sessions: (BotUserSession | undefined)[] = [];
  let receivedAt = 0;
  let followUps = 0;

  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];

    for await (const chunk of request) chunks.push(Buffer.from(chunk));

    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
    const path = decodeURIComponent(new URL(request.url ?? '/', 'http://127.0.0.1').pathname);
    const method = request.method ?? 'GET';

    requests.push({ method, path, body });

    const reply = (value: unknown, status = 200) => {
      response.writeHead(status, { 'content-type': 'application/json' });
      response.end(JSON.stringify(value));
    };

    if (path === '/gaia/auth/external-session-exchanges') {
      await new Promise(resolve => setTimeout(resolve, options.delayMs ?? 0));
      reply(options.failExchange ? { message: 'Fixture exchange failed' } : options.linked === false
        ? { linked: false }
        : { linked: true, user: { id: 'gaia-fixture' }, access_token: 'delegated-fixture', expires_in: 3600 },
        options.failExchange ? 503 : 200);
      return;
    }

    if (path.endsWith('/callback')) {
      if (options.failAck || Date.now() - receivedAt >= 3000) {
        reply({ message: 'Unknown interaction', code: 10062 }, 404);
      } else {
        response.writeHead(204);
        response.end();
      }

      return;
    }

    if (method === 'DELETE') {
      if (options.failDelete) reply({ message: 'Unknown message', code: 10008 }, 404);
      else {
        response.writeHead(204);
        response.end();
      }

      return;
    }

    if (method === 'POST' && path.includes('/webhooks/')) {
      followUps++;

      if (followUps === options.failFollowUpAt) {
        reply({ message: 'Missing Permissions', code: 50013 }, 403);
        return;
      }
    }

    if (method === 'PATCH' && options.failNotice) {
      reply({ message: 'Unknown message', code: 10008 }, 404);
      return;
    }

    reply({
      id: '100000000000000009',
      channel_id: '100000000000000003',
      author: { id: '100000000000000002', username: 'fixture-bot', discriminator: '0000', bot: true },
      content: body.content ?? '',
      flags: body.flags ?? 0,
      timestamp: new Date().toISOString(),
      type: 0,
      attachments: [],
      embeds: [],
      mentions: [],
      mention_roles: [],
    });
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  t.after(() => {
    server.closeAllConnections();
    server.close();
  });

  const address = server.address();

  assert.ok(address && typeof address !== 'string');

  const origin = `http://127.0.0.1:${address.port}`;
  const original = { ...config };

  t.after(() => Object.assign(config, original));
  Object.assign(config, {
    gaiaFrameworkApiBaseUrl: origin,
    gaiaFrameworkApiBasePath: '/gaia',
    gaiaFrameworkApiKey: 'fixture-service-key',
  });

  const client = new Client({ intents: [], rest: { api: origin, retries: 0 } });
  const dispatcher = new DiscordInteractionCommandDispatcher(logger, new MediatorFactory(new DiscordMediator(logger)), [{
    prefix: '/chat',
    async execute(context) {
      sessions.push(context.botSession);
      if (options.failCommand) throw new Error('Fixture command failed');
      return options.outputContent ?? options.outputText ?? 'Fixture public result';
    },
  }]);
  const handler = new DiscordInteractionHandler(new DiscordCommandInteractionHandler(dispatcher, logger), logger);
  const bot = new DiscordBot({} as never, handler, logger, {
    connect() { }, disconnect() { },
  } as never, new UserService(logger, new AuthService(logger)), {
    async leaveVoiceChannel() { },
  } as never);

  Object.assign(bot, { client });
  t.mock.method(bot, 'registerCommands', async () => { });
  t.mock.method(client, 'login', async () => {
    queueMicrotask(() => client.emit(Events.ClientReady, client as Client<true>));
    return 'fixture-login';
  });
  t.after(() => bot.stop());
  await bot.start();

  const interaction = Reflect.construct(ChatInputCommandInteraction, [client, {
    id: '100000000000000001',
    application_id: '100000000000000002',
    token: 'fixture-interaction-token',
    type: 2,
    version: 1,
    locale: 'en-US',
    entitlements: [],
    authorizing_integration_owners: {},
    channel: { id: '100000000000000003', type: 1 },
    user: { id: '100000000000000004', username: 'fixture-user', discriminator: '0000' },
    data: { id: '100000000000000005', name: 'chat', type: 1 },
  }]) as ChatInputCommandInteraction;

  return {
    requests,
    sessions,
    async dispatch() {
      receivedAt = Date.now();
      const callback = client.listeners('interactionCreate')[0];

      assert.ok(callback);
      await Reflect.apply(callback, client, [interaction]);
    },
  };
}

test('Discord acknowledges before a slow real session exchange and publishes authorized output', { timeout: 10_000 }, async t => {
  const f = await fixture(t, { delayMs: 3100 });

  await f.dispatch();

  assert.ok(f.requests[0].path.endsWith('/callback'));
  assert.equal(f.requests[0].body.type, 4);
  assert.equal((f.requests[0].body.data as { flags: number }).flags, MessageFlags.Ephemeral);
  assert.equal(f.requests[1].path, '/gaia/auth/external-session-exchanges');
  assert.equal(f.sessions[0]?.userId, 'gaia-fixture');
  assert.equal(f.sessions[0]?.accessToken, 'delegated-fixture');

  const result = f.requests.find(request => request.method === 'POST' && request.path.includes('/webhooks/'));

  assert.equal(result?.body.content, 'Fixture public result');
  assert.equal(Number(result.body.flags ?? 0) & MessageFlags.Ephemeral, 0);
  assert.deepEqual(result.body.allowed_mentions, { parse: [] });
  assert.equal(f.requests.at(-1)?.method, 'DELETE');
});

for (const failure of ['unlinked', 'exchange', 'command', 'ack'] as const) {
  test(`Discord ${failure} remains private and bounded`, async t => {
    const f = await fixture(t, {
      linked: failure === 'unlinked' ? false : undefined,
      failExchange: failure === 'exchange',
      failCommand: failure === 'command',
      failAck: failure === 'ack',
    });

    await f.dispatch();

    assert.equal(f.requests.filter(request => request.method === 'POST' && request.path.includes('/webhooks/')).length, 0);
    assert.equal(f.sessions.length, failure === 'command' ? 1 : 0);

    if (failure === 'ack') {
      assert.ok(f.requests.every(request => request.path.endsWith('/callback')));
    } else {
      const notice = f.requests.at(-1);

      assert.equal(notice?.method, 'PATCH');
      assert.ok(notice.path.endsWith('/messages/@original'));
      assert.match(String(notice.body.content), failure === 'unlinked' ? /not linked/ : /could not process/);
    }
  });
}

test('Discord failed status deletion leaves a completed private notice without repeating output', async t => {
  const f = await fixture(t, { failDelete: true });

  await f.dispatch();

  assert.equal(f.requests.filter(request => request.method === 'POST' && request.path.includes('/webhooks/')).length, 1);
  assert.equal(f.requests.at(-1)?.body.content, 'GAIA finished processing your request.');
});

for (const failNotice of [false, true]) {
  test(`Discord partial slash delivery keeps a private recovery notice; notice fails=${failNotice}`, async t => {
    const f = await fixture(t, { outputText: 'x'.repeat(4000), failFollowUpAt: 2, failNotice });

    await f.dispatch();

    const followUps = f.requests.filter(request =>
      request.method === 'POST' && request.path.includes('/webhooks/'));
    const notices = f.requests.filter(request => request.method === 'PATCH');

    assert.equal(f.sessions.length, 1);
    assert.equal(followUps.length, 2);
    assert.equal(String(followUps[0].body.content).length, 1800);
    assert.equal(notices.length, 1);
    assert.ok(notices[0].path.endsWith('/messages/@original'));
    assert.match(String(notices[0].body.content), /Check the conversation in GAIA before retrying/);
    assert.doesNotMatch(String(notices[0].body.content), /Please try again/);
    assert.equal(f.requests.some(request => request.method === 'DELETE'), false);
  });
}

for (const first of ['text', 'image'] as const) {
  for (const second of ['text', 'image'] as const) {
    for (const failNotice of [false, true]) {
      test(`Discord ${first}/${second} partial slash response avoids replay advice; notice fails=${failNotice}`, async t => {
        const outputContent = [first, second].map((type, index) => type === 'text'
          ? { type, text: `Fixture response ${index + 1}` }
          : { type, url: `https://gaia.example.test/image-${index + 1}.png` });
        const f = await fixture(t, { outputContent, failFollowUpAt: 2, failNotice });

        await f.dispatch();

        const followUps = f.requests.filter(request =>
          request.method === 'POST' && request.path.includes('/webhooks/'));
        const notices = f.requests.filter(request => request.method === 'PATCH');

        assert.equal(f.sessions.length, 1);
        assert.equal(followUps.length, 2);
        assert.equal(notices.length, 1);
        assert.ok(notices[0].path.endsWith('/messages/@original'));
        assert.match(String(notices[0].body.content), /Check the conversation in GAIA before retrying/);
        assert.doesNotMatch(String(notices[0].body.content), /Please try again/);
        assert.equal(f.requests.some(request => request.method === 'DELETE'), false);
        assert.ok(followUps.every(request => JSON.stringify(request.body.allowed_mentions) === '{"parse":[]}'));
      });
    }
  }
}
