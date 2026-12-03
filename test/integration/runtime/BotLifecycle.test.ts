import { TelegramPollingClient } from '../../../src/bots/telegram/services/TelegramPollingClient.js';
import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import type { App } from '@slack/bolt';
import { Events } from 'discord.js';
import { BotInitializer } from '../../../src/bots/BotInitializer.js';
import { ConfiguredBot } from '../../../src/bots/ConfiguredBot.js';
import { DiscordBot } from '../../../src/bots/discord/DiscordBot.js';
import { TelegramBot } from '../../../src/bots/telegram/TelegramBot.js';
import { SlackBot } from '../../../src/bots/slack/SlackBot.js';
import { InteractionCommandSchemas } from '../../../src/bots/discord/commands/interactions/schemas/commandSchemas.js';
import { DiscordChatInteractionCommand } from '../../../src/bots/discord/commands/interactions/DiscordChatInteractionCommand.js';
import { DiscordImageInteractionCommand } from '../../../src/bots/discord/commands/interactions/DiscordImageInteractionCommand.js';
import { validateBotConfig } from '../../../src/config/validation.js';
import { config } from '../../../src/config/config.js';
import { startBots } from '../../../src/main.js';

const logger = {
  info() {},
  warn() {},
  debug() {},
  error() {},
};

test('real DI graph isolates a missing Telegram token from Discord and Slack construction', () => {
  const fixture = fileURLToPath(
    new URL('./fixtures/MissingTelegramTokenFixture.js', import.meta.url),
  );
  const output = execFileSync(process.execPath, [fixture], {
    env: {
      ...process.env,
      GAIA_FRAMEWORK_API_BASE_URL: 'http://127.0.0.1:1',
      GAIA_FRAMEWORK_API_BASE_PATH: '/api/v1',
      GAIA_FRAMEWORK_API_KEY: 'fixture-only',
      DISCORD_BOT_ENABLED: 'true',
      DISCORD_BOT_TOKEN: 'fixture-only',
      TELEGRAM_BOT_ENABLED: 'true',
      TELEGRAM_API_KEY: '',
      SLACK_BOT_ENABLED: 'true',
      SLACK_BOT_OAUTH_TOKEN: 'xoxb-fixture-only',
      SLACK_APP_TOKEN: 'xapp-fixture-only',
    },
    encoding: 'utf8',
    timeout: 10_000,
  });

  assert.match(output, /Other adapters constructed; Telegram configuration failure isolated/);
});

test('failed adapters are cleaned up and do not prevent a working adapter starting', async () => {
  const calls: string[] = [];
  const initializer = new BotInitializer(logger, [
    {
      enabled: true,
      async start() {
        throw new Error('private failure');
      },
      async stop() {
        calls.push('failed stopped');
      },
    },
    {
      enabled: true,
      async start() {
        calls.push('healthy started');
      },
      async stop() {
        calls.push('healthy stopped');
      },
    },
    {
      enabled: false,
      async start() {
        assert.fail('disabled');
      },
    },
  ]);

  assert.deepEqual(await initializer.initializeBots(), { started: 1, failed: 1 });
  assert.deepEqual(calls, ['failed stopped', 'healthy started']);

  await initializer.shutdownBots();

  assert.ok(calls.includes('healthy stopped'));
});

test('no enabled adapter is reported accurately; all enabled adapters failing rejects', async () => {
  assert.deepEqual(await new BotInitializer(logger, []).initializeBots(), {
    started: 0,
    failed: 0,
  });

  const initializer = new BotInitializer(logger, [
    {
      enabled: true,
      async start() {
        throw new Error('private');
      },
    },
  ]);

  await assert.rejects(initializer.initializeBots(), /No enabled bot could start/);
});

test('startup logging distinguishes partial startup, all disabled, and total failure', async () => {
  const entries: string[] = [];
  const log = {
    ...logger,
    info(text: string) {
      entries.push(text);
    },
    warn(text: string) {
      entries.push(text);
    },
  };

  await startBots(
    new BotInitializer(logger, [
      {
        enabled: true,
        async start() {},
      },
      {
        enabled: true,
        async start() {
          throw Error();
        },
      },
    ]),
    log,
  );
  await startBots(new BotInitializer(logger, []), log);

  await assert.rejects(
    startBots(
      new BotInitializer(logger, [
        {
          enabled: true,
          async start() {
            throw Error();
          },
        },
      ]),
      log,
    ),
  );
  assert.deepEqual(entries, ['Bots started with adapter failures', 'No bots enabled']);
});

test('real DI graph permits all adapters disabled without starting network clients', () => {
  const module = new URL('../../../src/di/inversify.config.js', import.meta.url).href;
  const script = `const {container}=await import(${JSON.stringify(module)}); const b=container.get(Symbol.for('BotInitializer')); console.log(JSON.stringify(await b.initializeBots()));`;
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: {
      ...process.env,
      DISCORD_BOT_ENABLED: 'false',
      SLACK_BOT_ENABLED: 'false',
      TELEGRAM_BOT_ENABLED: 'false',
    },
    encoding: 'utf8',
    timeout: 15_000,
  });

  assert.match(output, /"started":0,"failed":0/);
});

test('configuration validates only the selected adapter and never includes secret values', (t) => {
  const valid = {
    ...config,
    gaiaFrameworkApiKey: 'fixture-secret',
    gaiaFrameworkApiBaseUrl: 'http://127.0.0.1:3001',
    gaiaFrameworkApiBasePath: '',
    discordBotToken: 'fixture-discord',
    slackBotToken: '',
    slackAppToken: '',
    telegramApiKey: '',
  };

  assert.doesNotThrow(() => validateBotConfig('discord', valid));
  assert.throws(() => validateBotConfig('slack', valid), /SLACK_BOT_OAUTH_TOKEN/);
  assert.throws(
    () =>
      validateBotConfig('discord', {
        ...valid,
        gaiaFrameworkApiBaseUrl: 'http://user:fixture-secret@example.com',
      }),
    (error) => {
      assert.ok(error instanceof Error);
      assert.doesNotMatch(error.message, /fixture-secret/);

      return true;
    },
  );

  const before = { ...config };

  t.after(() => Object.assign(config, before));
  Object.assign(config, valid);

  let constructed = false;
  const bot = new ConfiguredBot('slack', true, () => {
    constructed = true;

    throw Error();
  });

  return assert
    .rejects(bot.start(), /SLACK_BOT_OAUTH_TOKEN/)
    .then(() => assert.equal(constructed, false));
});

test('Telegram requires platform credentials without manual user lists; legacy list settings are ignored', () => {
  const module = new URL('../../../src/config/validation.js', import.meta.url).href;
  const script = `const {validateBotConfig}=await import(${JSON.stringify(module)}); validateBotConfig('telegram'); console.log('validated');`;
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: {
      ...process.env,
      GAIA_FRAMEWORK_API_BASE_URL: 'http://127.0.0.1:3001',
      GAIA_FRAMEWORK_API_BASE_PATH: '/api/v1',
      GAIA_FRAMEWORK_API_KEY: 'fixture-key',
      TELEGRAM_API_KEY: 'fixture-token',
      TELEGRAM_ALLOWED_USER_IDS: 'obsolete-invalid-setting',
      TELEGRAM_ADMIN_USER_IDS: 'obsolete-invalid-setting',
    },
    encoding: 'utf8',
    timeout: 15_000,
  });

  assert.match(output, /validated/);
  assert.throws(
    () =>
      validateBotConfig('telegram', {
        ...config,
        gaiaFrameworkApiBaseUrl: 'http://127.0.0.1:3001',
        gaiaFrameworkApiBasePath: '/api/v1',
        gaiaFrameworkApiKey: 'fixture-key',
        telegramApiKey: '',
      }),
    /TELEGRAM_API_KEY/,
  );
});

for (const failLogin of [false, true]) {
  test(`Discord waits for gateway readiness and command registration; login failure=${failLogin}`, async () => {
    const calls: string[] = [];
    let finishRegistration!: () => void;
    const registration = new Promise<void>((resolve) => {
      finishRegistration = resolve;
    });
    const client = Object.assign(new EventEmitter(), {
      async login() {
        if (failLogin) throw new Error('fixture login rejected');
      },
    });
    const bot: DiscordBot = Object.assign(Object.create(DiscordBot.prototype), {
      client,
      loggerService: logger,
      botDeliveryClient: {
        connect() {
          calls.push('delivery');
        },
      },
      async registerCommands() {
        calls.push('register');
        await registration;
      },
    });
    let started = false;
    const pending = bot.start().then(() => {
      started = true;
    });

    if (failLogin) {
      await assert.rejects(pending, /fixture login rejected/);
      assert.equal(client.listenerCount(Events.ClientReady), 0);
    } else {
      await new Promise((resolve) => setImmediate(resolve));

      assert.equal(started, false);
      assert.deepEqual(calls, []);

      client.emit(Events.ClientReady);
      await new Promise((resolve) => setImmediate(resolve));

      assert.equal(started, false);
      assert.deepEqual(calls, ['register']);

      finishRegistration();
      await pending;

      assert.deepEqual(calls, ['register', 'delivery']);
    }
  });
}

test('Discord replaces stale slash commands with implemented commands', async () => {
  let registered: { name: string }[] = [];
  const bot = new DiscordBot(
    {} as never,
    {} as never,
    logger,
    {} as never,
    {} as never,
    {} as never,
  );

  Object.assign(bot, {
    client: {
      application: {
        commands: {
          async set(commands: typeof registered) {
            registered = commands;
          },
        },
      },
    },
  });
  await bot.registerCommands();

  const implemented = [
    '/models',
    '/model',
    '/clear',
    '/stop',
    '/open',
    '/help',
    new DiscordChatInteractionCommand(logger, {} as never).prefix,
    new DiscordImageInteractionCommand(logger, {} as never).prefix,
  ];

  assert.deepEqual(
    registered.map((command) => '/' + command.name),
    implemented,
  );
  assert.equal(registered.length, InteractionCommandSchemas.length);
});

for (const pollFails of [false, true]) {
  test(`Telegram starts delivery only after its first explicit poll; poll failure=${pollFails}`, async () => {
    const calls: string[] = [];
    let finishPoll!: () => void;
    const firstPoll = new Promise<void>((resolve) => {
      finishPoll = resolve;
    });
    const client = Object.assign(new EventEmitter(), {
      api: {
        async getMe() {
          calls.push('identity');
        },
      },
      async startPolling() {
        calls.push('poll');
        await firstPoll;

        if (pollFails) throw new Error('Telegram initial polling rejected');
      },
      async stopPolling() {
        calls.push('stop');
      },
    });
    const bot: TelegramBot = Object.assign(Object.create(TelegramBot.prototype), {
      client,
      loggerService: logger,
      commandDispatcher: { getTelegramMenuCommands: () => [] },
      botDeliveryClient: {
        connect() {
          calls.push('delivery');
        },
        disconnect() {},
      },
    });
    const pending = bot.start();

    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(calls, ['identity', 'poll']);

    finishPoll();

    if (pollFails) await assert.rejects(pending, /initial polling rejected/);
    else {
      await pending;

      assert.deepEqual(calls, ['identity', 'poll', 'delivery']);
    }

    assert.equal(client.listenerCount('polling_error'), 0);

    await bot.stop();

    assert.equal(client.listenerCount('message'), 0);
  });
}

for (const authFails of [false, true]) {
  test(`Slack explicitly awaits deferred authentication; failure=${authFails}`, async (t) => {
    const before = { ...config };

    t.after(() => Object.assign(config, before));
    Object.assign(config, {
      slackBotToken: 'xoxb-fixture-only',
      slackAppToken: 'xapp-fixture-only',
    });

    const calls: string[] = [];
    const bot = new SlackBot(
      logger,
      {} as never,
      {} as never,
      {
        connect() {
          calls.push('delivery');
        },
      } as never,
    );
    const app = (bot as unknown as { app: App }).app;

    t.mock.method(app.client.auth, 'test', async () => {
      calls.push('auth');

      if (authFails) throw new Error('fixture auth rejected');

      return {
        ok: true,
        user_id: 'fixture-user',
        bot_id: 'fixture-bot',
      };
    });
    t.mock.method(app, 'start', async () => {
      calls.push('socket');
    });
    await new Promise((resolve) => setImmediate(resolve));

    assert.deepEqual(calls, []);

    if (authFails) {
      await assert.rejects(bot.start(), /fixture auth rejected/);
      assert.deepEqual(calls, ['auth']);
    } else {
      await bot.start();

      assert.deepEqual(calls, ['auth', 'socket', 'delivery']);
    }
  });
}

for (const pollFails of [false, true]) {
  test(`real Telegram library first-poll lifecycle against local HTTP; failure=${pollFails}`, async (t) => {
    let polls = 0;
    const server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');

      if (req.url?.endsWith('/getUpdates')) {
        polls++;
        res.statusCode = pollFails ? 401 : 200;
        res.end(
          JSON.stringify(
            pollFails
              ? {
                  ok: false,
                  error_code: 401,
                  description: 'fixture invalid token',
                }
              : { ok: true, result: [] },
          ),
        );
      } else
        res.end(
          JSON.stringify({
            ok: true,
            result: {
              id: 123,
              is_bot: true,
              username: 'fixture',
            },
          }),
        );
    });

    server.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });

    const address = server.address();

    assert.ok(address && typeof address !== 'string');

    const before = { ...config };

    t.after(() => Object.assign(config, before));
    Object.assign(config, {
      telegramApiKey: 'fixture',
    });

    const client = new TelegramPollingClient('fixture', logger, {
      apiRoot: `http://127.0.0.1:${address.port}`,
    });
    const service = { getBot: () => client };
    let connected = false;
    const bot = new TelegramBot(
      {} as never,
      { getTelegramMenuCommands: () => [] } as never,
      service as never,
      logger,
      {} as never,
      {
        connect() {
          connected = true;
        },
        disconnect() {},
      } as never,
    );

    t.after(() => bot.stop());

    assert.equal(client.isPolling(), false);

    if (pollFails) await assert.rejects(bot.start(), /initial polling rejected/);
    else await bot.start();

    assert.equal(connected, !pollFails);
    assert.equal(polls, 1);
  });
}

for (const failure of ['voice', 'delivery'] as const) {
  test(`Discord still destroys its client when ${failure} cleanup fails`, async () => {
    const calls: string[] = [];
    const bot: DiscordBot = Object.assign(Object.create(DiscordBot.prototype), {
      voiceManager: {
        async leaveVoiceChannel() {
          calls.push('voice');
          if (failure === 'voice') throw new Error('fixture cleanup failure');
        },
      },
      botDeliveryClient: {
        disconnect() {
          calls.push('delivery');
          if (failure === 'delivery') throw new Error('fixture cleanup failure');
        },
      },
      client: {
        async destroy() {
          calls.push('client');
        },
      },
    });

    await assert.rejects(bot.stop(), /fixture cleanup failure/);
    assert.deepEqual(calls, ['voice', 'delivery', 'client']);
  });
}
