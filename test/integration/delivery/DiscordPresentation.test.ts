import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { CommandInteraction, Events, MessageFlags, type ChatInputCommandInteraction } from 'discord.js';
import { createDiscordResponder } from '../../../src/bots/discord/interactions/DiscordResponder.js';
import { DiscordMediator } from '../../../src/bots/discord/mediators/DiscordMediator.js';
import { DiscordBot } from '../../../src/bots/discord/DiscordBot.js';
import { discordText } from '../../../src/bots/discord/messages/DiscordText.js';
import { BotDeliveryFailure, type BotDeliveryPayload } from '../../../src/services/BotDeliveryClient.js';

const logger = { debug() { }, info() { }, warn() { }, error() { } };
const mask = '[https://example.com/](https://example.com/)';
const canonical = `Answer ${mask} <@123>\n\`\`\`text\n${'x'.repeat(2100)}${mask}\n\`\`\`\nAfter ${mask}`;
type Payload = { content: string; allowedMentions?: unknown; flags?: number };

for (const failOnSend of [1, 2]) {
  test(`Discord source-footer delivery preserves the outcome after ${failOnSend - 1} accepted items`, async () => {
    const sent: Payload[] = [];
    const target = {
      user: { id: 'fixture-user' }, guildId: 'fixture-guild', channelId: 'fixture-channel',
      channel: {
        isSendable: () => true,
        async send(payload: Payload) {
          if (sent.length + 1 === failOnSend) throw { status: 429 };

          sent.push(payload);
          return {};
        },
      },
    } as unknown as ChatInputCommandInteraction;

    await assert.rejects(createDiscordResponder(target).deliver({
      content: [{ type: 'text', text: 'Saved answer' }],
      webSources: {
        version: 1,
        entries: [{ url: 'https://example.com/source', citedInAnswer: true }],
      },
    }), (error: unknown) => {
      assert.ok(error instanceof BotDeliveryFailure);
      assert.equal(error.outcome, failOnSend === 1 ? 'not_sent' : 'unknown');
      assert.equal(error.retryable, failOnSend === 1);
      assert.equal(error.code, failOnSend === 1 ? 'platform_rate_limited' : 'platform_partial_delivery');
      return true;
    });
    assert.equal(sent.length, failOnSend - 1);
  });
}

test('Discord responder formats streaming posts/edits, private replies and final delivery once before chunking', async () => {
  const posted: Payload[] = [], edited: Payload[] = [], privateReplies: Payload[] = [];
  const target = {
    user: { id: 'fixture-user' }, guildId: 'fixture-guild', channelId: 'fixture-channel',
    channel: {
      isSendable: () => true, async send(payload: Payload) {
        posted.push(payload);

        return { async edit(next: Payload) { edited.push(next); } };
      }
    },
    isButton: () => false,
    async followUp(payload: Payload) { privateReplies.push(payload); },
  } as unknown as ChatInputCommandInteraction;
  const responder = createDiscordResponder(target);
  const view = { text: mask, buttons: [{ label: 'Open', url: 'https://example.com/' }] };
  const handle = await responder.post(view);

  await handle.update(view);
  assert.equal(posted[0].content, '<https://example.com/>');
  assert.equal(edited[0].content, '<https://example.com/>');
  assert.equal(view.text, mask);
  posted.length = 0;

  await responder.replyPrivate({ text: canonical });
  await responder.deliver([{ type: 'text', text: canonical }]);

  for (const messages of [privateReplies, posted]) {
    assert.equal(messages.map(message => message.content).join(''), discordText(canonical));
    assert.ok(messages.every(message => message.content.length <= 1800));
    assert.ok(messages.every(message => JSON.stringify(message.allowedMentions) === '{"parse":[],"repliedUser":false}'));
  }

  assert.ok(privateReplies.every(message => message.flags === MessageFlags.Ephemeral));
});

test('legacy Discord mediator uses the same complete-text presentation before splitting', async () => {
  const messages: Payload[] = [];
  const interaction = Object.assign(Object.create(CommandInteraction.prototype), {
    async followUp(payload: Payload) { messages.push(payload); },
  });

  await new DiscordMediator(logger).sendMessageToClient([{ type: 'text', text: canonical }], { interaction, userId: 'fixture-user' });
  assert.equal(messages.map(message => message.content).join(''), discordText(canonical));
  assert.ok(messages.every(message => message.content.length <= 1800));
  assert.ok(messages.every(message => JSON.stringify(message.allowedMentions) === '{"parse":[]}'));
});

test('Discord scheduled receiver shares presentation and retains its no-mentions payload', async () => {
  const messages: Payload[] = [];
  let deliver: ((payload: BotDeliveryPayload) => Promise<void>) | undefined;
  const client = Object.assign(new EventEmitter(), {
    user: { id: 'fixture-bot' }, isReady: () => false,
    async login() { setImmediate(() => client.emit(Events.ClientReady)); },
    channels: { async fetch() { return { isSendable: () => true, async send(payload: Payload) { messages.push(payload); } }; } },
  });
  const bot: DiscordBot = Object.assign(Object.create(DiscordBot.prototype), {
    client, loggerService: logger, async registerCommands() { },
    botDeliveryClient: { connect(_platform: string, callback: typeof deliver) { deliver = callback; } },
  });

  await bot.start();
  assert.ok(deliver);
  await deliver({ version: 1, deliveryId: 'fixture-delivery', conversationId: 'fixture-conversation', sourceConversationId: 'fixture-channel', text: canonical });
  assert.equal(messages.map(message => message.content).join(''), discordText(canonical));
  assert.ok(messages.every(message => message.content.length <= 2000));
  assert.ok(messages.every(message => JSON.stringify(message.allowedMentions) === '{"parse":[]}'));
});
