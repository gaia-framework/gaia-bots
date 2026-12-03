import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { Events, MessageFlags } from 'discord.js';
import { DiscordBot } from '../../../src/bots/discord/DiscordBot.js';
import { SlackBot } from '../../../src/bots/slack/SlackBot.js';
import {
  createSlackResponder,
  slackView,
} from '../../../src/bots/slack/interactions/SlackResponder.js';
import { SlackEphemeralThreads } from '../../../src/bots/slack/interactions/SlackEphemeralThreads.js';
import { TelegramBot } from '../../../src/bots/telegram/TelegramBot.js';
import { eventually, interactiveFixture } from './fixtures/InteractiveBotFixture.js';

const logger = { info() {}, warn() {}, error() {}, debug() {} };

test('Discord acknowledges native buttons privately before performing the GAIA account exchange', async (t) => {
  const fixture = await interactiveFixture(t);
  const order: string[] = [];
  const client = Object.assign(new EventEmitter(), {
    user: { id: 'bot' },
    isReady: () => false,
    async login() {
      setImmediate(() => client.emit(Events.ClientReady));
    },
  });
  const bot: DiscordBot = Object.assign(Object.create(DiscordBot.prototype), {
    client,
    controls: fixture.service,
    loggerService: logger,
    async registerCommands() {},
    botDeliveryClient: { connect() {} },
  });

  await bot.start();

  const callback = client.listeners('interactionCreate')[0];

  await callback({
    isButton: () => true,
    customId: 'gaia:expired',
    user: { id: 'external-owner' },
    channelId: 'scope-one',
    guildId: 'guild',
    deferred: true,
    async deferReply(payload: { flags: number }) {
      assert.equal(payload.flags, MessageFlags.Ephemeral);
      order.push('ack');
    },
    async editReply(payload: { content: string }) {
      assert.match(payload.content, /expired/);
      order.push('private');
    },
  });

  assert.deepEqual(order, ['ack', 'private']);
  assert.equal(
    fixture.requests.filter((request) => request.path.endsWith('/external-session-exchanges'))
      .length,
    1,
  );
});

test('Slack registers Socket Mode actions and slash controls, acknowledges first, and keeps channel controls ephemeral', async (t) => {
  const fixture = await interactiveFixture(t);
  const privateReplies: { channel: string; thread_ts?: string; text: string }[] = [];
  const handlers = new Map<string, (input: never) => Promise<void>>();
  const acknowledgements: string[] = [];
  const client = {
    chat: {
      async postEphemeral(payload: { channel: string; thread_ts?: string; text: string }) {
        privateReplies.push(payload);
        return { ok: true };
      },
    },
  };
  const app = {
    async init() {},
    async start() {},
    async stop() {},
    action(pattern: RegExp, callback: (input: never) => Promise<void>) {
      handlers.set(pattern.source, callback);
    },
    command(name: string, callback: (input: never) => Promise<void>) {
      handlers.set(name, callback);
    },
    message(callback: (input: never) => Promise<void>) {
      handlers.set('message', callback);
    },
    event(name: string, callback: (input: never) => Promise<void>) {
      handlers.set(name, callback);
    },
  };
  const users = {
    lookupExternalUser: async () => ({
      linked: true,
      id: fixture.session.userId,
      session: { ...fixture.session, provider: 'slack' },
    }),
  };
  const bot: SlackBot = Object.assign(Object.create(SlackBot.prototype), {
    app,
    controls: fixture.service,
    userService: users,
    loggerService: logger,
    botDeliveryClient: { connect() {}, disconnect() {} },
  });

  await bot.start();
  t.after(() => bot.stop());
  await handlers.get('/gaia')!({
    ack: async () => {
      acknowledgements.push('slash');
    },
    command: { text: 'models', user_id: 'external-owner', channel_id: 'C123' },
    client,
  } as never);

  assert.equal(privateReplies[0].channel, 'C123');
  assert.match(privateReplies[0].text, /Available models/);

  await handlers.get('^gaia_control_')!({
    ack: async () => {
      acknowledgements.push('button');
    },
    client,
    body: {
      type: 'block_actions',
      channel: { id: 'C123' },
      user: { id: 'external-owner' },
      message: { thread_ts: '123.45' },
    },
    action: { value: 'gaia:expired' },
  } as never);

  assert.deepEqual(acknowledgements, ['slash', 'button']);
  assert.equal(privateReplies[1].thread_ts, '123.45');
  assert.match(privateReplies[1].text, /expired/);
});

test('Slack restores an ephemeral approval callback thread without weakening actor or channel checks', async (t) => {
  const fixture = await interactiveFixture(t, 'approval');
  const ephemeralThreads = new SlackEphemeralThreads();
  type SlackPayload = {
    channel: string;
    thread_ts?: string;
    text: string;
    blocks?: ReturnType<typeof slackView>['blocks'];
  };
  const publicReplies: SlackPayload[] = [];
  const privateReplies: SlackPayload[] = [];
  const edits: SlackPayload[] = [];
  const handlers = new Map<string, (input: never) => Promise<void>>();
  const client = {
    chat: {
      async postMessage(payload: SlackPayload) {
        publicReplies.push(payload);

        return { ok: true, ts: `status-${publicReplies.length}` };
      },
      async update(payload: SlackPayload) {
        edits.push(payload);

        return { ok: true };
      },
      async postEphemeral(payload: SlackPayload) {
        privateReplies.push(payload);

        return { ok: true };
      },
    },
  };
  const app = {
    async init() {},
    async start() {},
    async stop() {},
    action(pattern: RegExp, callback: (input: never) => Promise<void>) {
      handlers.set(pattern.source, callback);
    },
    command() {},
    message() {},
    event() {},
  };
  const bot: SlackBot = Object.assign(Object.create(SlackBot.prototype), {
    app,
    ephemeralThreads,
    controls: fixture.service,
    loggerService: logger,
    botDeliveryClient: { connect() {}, disconnect() {} },
  });
  const actionId = (payload: SlackPayload, label: string): string => {
    const button = (payload.blocks ?? [])
      .flatMap((block) => (block.type === 'actions' ? block.elements : []))
      .find((element) => element.type === 'button' && element.text.text === label);

    assert.ok(button?.type === 'button' && button.value);

    return button.value;
  };
  const callback = async (
    value: string,
    channel = 'C123',
    user = fixture.session.providerUserId,
    threadTs?: string,
  ) => {
    await handlers.get('^gaia_control_')!({
      ack: async () => {},
      client,
      body: {
        type: 'block_actions',
        channel: { id: channel },
        user: { id: user },
        message: { ts: 'ephemeral-one', ...(threadTs ? { thread_ts: threadTs } : {}) },
        container: { is_ephemeral: !threadTs },
      },
      action: { value },
    } as never);
  };

  await bot.start();
  t.after(() => bot.stop());

  const responder = createSlackResponder(
    client as never,
    'C123',
    fixture.session.providerUserId,
    false,
    '123.45',
    ephemeralThreads,
  );
  const context = fixture.service.context(
    { ...fixture.session, provider: 'slack' },
    { source: 'slack', sourceConversationId: 'C123:thread:123.45' },
    responder,
  );

  await context.chat('A private thread approval request');
  await callback(actionId(edits.at(-1)!, 'Review approval privately'), 'C123', undefined, '123.45');

  const approve = actionId(privateReplies.at(-1)!, 'Approve');

  await callback(approve, 'C999');
  await callback(approve, 'C123', 'another-user');

  assert.equal(fixture.requests.filter((request) => request.path.endsWith('/approve')).length, 0);

  await callback(approve);
  await eventually(() => publicReplies.some((reply) => reply.text === 'Canonical fixture answer'));

  assert.equal(fixture.approval.status, 'approved');
  assert.equal(fixture.requests.filter((request) => request.path.endsWith('/approve')).length, 1);
  assert.ok(
    publicReplies.every((reply) => reply.channel === 'C123' && reply.thread_ts === '123.45'),
  );
  assert.ok(
    privateReplies.some(
      (reply) => reply.text.startsWith('Approved.') && reply.thread_ts === '123.45',
    ),
  );
  assert.ok(!JSON.stringify(publicReplies).includes('private-approval-detail'));
});

test('Telegram registers the native menu and acknowledges callbacks before returning a private response', async (t) => {
  const fixture = await interactiveFixture(t);
  const replies: { chatId: number; text: string }[] = [];
  const order: string[] = [];
  let menu: { command: string }[] = [];
  const client = Object.assign(new EventEmitter(), {
    async startPolling() {},
    async stopPolling() {},
    api: {
      async getMe() {},
      async setMyCommands({ commands }: { commands: { command: string }[] }) {
        menu = commands;
      },
      async answerCallbackQuery() {
        order.push('ack');
      },
      async sendMessage({ chat_id: chatId, text }: { chat_id: number; text: string }) {
        replies.push({ chatId, text });
        order.push('private');
      },
    },
  });
  const bot = new TelegramBot(
    {} as never,
    { getTelegramMenuCommands: () => [] } as never,
    { getBot: () => client } as never,
    logger,
    {} as never,
    { connect() {}, disconnect() {} } as never,
    fixture.service,
  );

  await bot.start();
  t.after(() => bot.stop());
  assert.ok(
    ['models', 'model', 'clear', 'stop', 'open', 'help'].every((command) =>
      menu.some((item) => item.command === command),
    ),
  );
  assert.ok(!menu.some((item) => item.command === 'recover'));
  assert.ok(!menu.some((item) => item.command === 'status'));

  client.emit('callback_query', {
    id: 'callback',
    data: 'gaia:expired',
    from: { id: 123 },
    message: { chat: { id: -100, type: 'supergroup' }, message_thread_id: 25 },
  });
  await eventually(() => replies.length === 1);

  assert.deepEqual(order, ['ack', 'private']);
  assert.equal(replies[0].chatId, 123);
  assert.match(replies[0].text, /expired/);
  assert.equal(
    fixture.requests.filter((request) => request.path.endsWith('/external-session-exchanges'))
      .length,
    1,
  );
});
