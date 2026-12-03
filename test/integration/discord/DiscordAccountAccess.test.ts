import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { ChannelType, Events } from 'discord.js';
import { DiscordBot } from '../../../src/bots/discord/DiscordBot.js';

const logger = { info() {}, warn() {}, debug() {}, error() {} };

for (const scenario of [
  { input: '!link', allowed: true },
  { input: '  <@123> !link', allowed: true },
  { input: '\t<@!123> !LINK\n', allowed: true },
  { input: '  <@123> !unlink', allowed: true },
  { input: '  <@123> !link-extra', allowed: false },
  { input: '  <@123> !chat hello', allowed: false },
  { input: '<@456> !link', allowed: false },
  { input: '<@!456> !unlink', allowed: false },
  { input: 'hello from a DM', allowed: false, channelType: ChannelType.DM },
]) {
  test(`Discord identity guard handles ${JSON.stringify(scenario.input)}`, async (t) => {
    let exchanges = 0;
    const handled: { userId: string; botSession?: unknown }[] = [];
    const replies: string[] = [];
    const client = Object.assign(new EventEmitter(), {
      user: { id: '123' },
      async login() {
        queueMicrotask(() => client.emit(Events.ClientReady));
      },
      async destroy() {},
    });
    const bot = new DiscordBot(
      {
        canHandle: () => true,
        async handle(context: { userId: string; botSession?: unknown }) {
          handled.push(context);
        },
      } as never,
      {} as never,
      logger,
      { connect() {}, disconnect() {} } as never,
      {
        async lookupExternalUser() {
          exchanges++;
          return { linked: false };
        },
      } as never,
      { async leaveVoiceChannel() {} } as never,
    );

    Object.assign(bot, { client });
    t.mock.method(bot, 'registerCommands', async () => {});
    t.after(() => bot.stop());
    await bot.start();

    const callback = client.listeners('messageCreate')[0];

    assert.ok(callback);
    await Reflect.apply(callback, client, [
      {
        content: scenario.input,
        author: { id: 'external-user', bot: false },
        mentions: {
          users: {
            has: (id: string) =>
              scenario.input.includes(`<@${id}>`) || scenario.input.includes(`<@!${id}>`),
          },
        },
        reference: { messageId: 'referenced-bot-message' },
        fetchReference: async () => ({ author: { id: '123' } }),
        channel: {
          type: scenario.channelType ?? ChannelType.GuildText,
          async send(payload: { content: string }) {
            replies.push(payload.content);
          },
        },
      },
    ]);

    assert.equal(exchanges, scenario.allowed ? 0 : 1);
    assert.equal(handled.length, scenario.allowed ? 1 : 0);

    if (scenario.allowed) {
      assert.equal(handled[0].userId, '');
      assert.equal(handled[0].botSession, undefined);
      assert.deepEqual(replies, []);
    } else {
      assert.equal(replies.length, 1);
      assert.match(replies[0], /not linked/);
    }
  });
}
