import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { BotUserSession } from '../../../src/services/AuthService.js';
import { BotControlRegistry } from '../../../src/common/interactive/BotControlRegistry.js';
import { conversationUrl } from '../../../src/common/interactive/BotLinks.js';
import { parseBotControlCommand } from '../../../src/common/commands/BotCommands.js';
import { InteractionCommandSchemas } from '../../../src/bots/discord/commands/interactions/schemas/commandSchemas.js';
import { discordView } from '../../../src/bots/discord/interactions/DiscordResponder.js';
import { slackView } from '../../../src/bots/slack/interactions/SlackResponder.js';
import {
  telegramReference,
  telegramDeliveryTarget,
  telegramView,
} from '../../../src/bots/telegram/interactions/TelegramResponder.js';

const session: BotUserSession = {
  userId: 'canonical-user',
  provider: 'telegram',
  providerUserId: '123',
  accessToken: 'fixture-only',
  expiresAt: Date.now() + 60_000,
};
const reference = { source: 'telegram', sourceConversationId: '456' };

test('controls bind the provider, external user, canonical account and public thread', () => {
  const registry = new BotControlRegistry();
  const id = registry.issue(session, 'thread-one', reference, { type: 'stop', runId: 'run-one' });

  assert.ok(Buffer.byteLength(id) <= 64);

  for (const attacker of [
    { ...session, userId: 'another-account' },
    { ...session, providerUserId: 'another-person' },
    { ...session, provider: 'discord' as const },
  ]) {
    assert.throws(() => registry.claim(id, attacker, 'thread-one'), /another user/);
  }

  assert.throws(() => registry.claim(id, session, 'thread-two'), /another user/);
  assert.equal(registry.claim(id, session, 'thread-one').action.type, 'stop');
  assert.throws(() => registry.claim(id, session, 'thread-one'), /already/);
  registry.release(id, true);
  assert.throws(() => registry.claim(id, session, 'thread-one'), /already/);
});

test('private continuation retains the original target and still requires the same account', () => {
  const registry = new BotControlRegistry();
  const id = registry.issue(session, 'public-topic', reference, {
    type: 'status',
    runId: 'run-one',
  });
  const record = registry.claim(id, session, 'private-chat', true);

  assert.deepEqual(record.reference, reference);
  registry.release(id, false);
  assert.throws(() =>
    registry.claim(id, { ...session, userId: 'relinked-account' }, 'private-chat', true),
  );
});

test('expired and evicted controls cannot trigger actions', () => {
  let now = 0;
  const registry = new BotControlRegistry(() => now, 10, 1);
  const first = registry.issue(session, '456', reference, { type: 'status', runId: 'run-one' });
  const second = registry.issue(session, '456', reference, { type: 'status', runId: 'run-two' });

  assert.throws(() => registry.claim(first, session, '456'), /expired/);
  now = 11;
  assert.throws(() => registry.claim(second, session, '456'), /expired/);
});

test('conversation links preserve the web-client base and reject credentials or non-web schemes', () => {
  assert.equal(
    conversationUrl('https://gaia.example/app/', 'id/with?symbols'),
    'https://gaia.example/app/conversations/id%2Fwith%3Fsymbols',
  );
  assert.equal(conversationUrl('https://user:secret@gaia.example', 'id'), undefined);
  assert.equal(conversationUrl('javascript:alert(1)', 'id'), undefined);
  assert.equal(conversationUrl('', 'id'), undefined);
});

test('control parsing preserves arguments and does not capture ordinary chat', () => {
  assert.deepEqual(parseBotControlCommand('/MODEL@GaiaBot provider/model'), {
    name: 'model',
    argument: 'provider/model',
  });
  assert.deepEqual(parseBotControlCommand('!stop run-one'), { name: 'stop', argument: 'run-one' });
  assert.deepEqual(parseBotControlCommand('!cancel run-one'), {
    name: 'cancel',
    argument: 'run-one',
  });
  assert.deepEqual(parseBotControlCommand('!status run-one'), {
    name: 'status',
    argument: 'run-one',
  });
  assert.equal(parseBotControlCommand('stop doing that'), undefined);
  assert.equal(parseBotControlCommand('/models-extra'), undefined);
  assert.equal(parseBotControlCommand('!recover run-one'), undefined);
  assert.equal(parseBotControlCommand('/recover@GaiaBot run-one'), undefined);
  assert.ok(!InteractionCommandSchemas.some((command) => command.name === 'recover'));
  assert.ok(!InteractionCommandSchemas.some((command) => command.name === 'status'));
  assert.deepEqual(
    InteractionCommandSchemas.find((command) => command.name === 'stop')?.options,
    [],
  );
  assert.ok(
    InteractionCommandSchemas.every((command) =>
      command.options.every((option) => option.name !== 'run'),
    ),
  );
});

test('native renderers keep opaque control IDs and links separate without duplicate Slack action IDs', () => {
  const view = {
    text: 'GAIA controls',
    buttons: [
      { label: 'Stop', actionId: 'gaia:one', danger: true },
      { label: 'Status', actionId: 'gaia:two' },
      { label: 'Open in GAIA', url: 'https://gaia.example/conversations/one' },
    ],
  };
  const discord = discordView(view);
  const slack = slackView(view);
  const telegram = telegramView(view);

  assert.deepEqual(discord.allowedMentions, { parse: [], repliedUser: false });
  assert.equal(discord.components[0].toJSON().components[0].type, 2);
  const actions = slack.blocks.find((block) => block.type === 'actions');

  assert.ok(actions && actions.type === 'actions');
  assert.equal(
    new Set(
      actions.elements.map((element) => ('action_id' in element ? element.action_id : undefined)),
    ).size,
    3,
  );
  assert.equal(telegram.reply_markup.inline_keyboard[0][0].callback_data, 'gaia:one');
  assert.equal(telegram.reply_markup.inline_keyboard[1][0].url, view.buttons[2].url);
});

test('Telegram forum topics have separate conversation identities', () => {
  const message = { chat: { id: -100 }, message_thread_id: 25 };

  assert.deepEqual(telegramReference(message as never), {
    source: 'telegram',
    sourceConversationId: '-100:topic:25',
  });
  assert.equal(telegramReference({ chat: { id: 100 } } as never).sourceConversationId, '100');

  assert.deepEqual(telegramDeliveryTarget('-100:topic:25'), {
    chatId: '-100',
    message_thread_id: 25,
  });
  assert.deepEqual(telegramDeliveryTarget('100'), { chatId: '100' });

  for (const invalid of ['-100:topic:0', '100:topic:9007199254740992', 'https://other.invalid']) {
    assert.equal(telegramDeliveryTarget(invalid), undefined);
  }
});
