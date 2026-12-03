import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { ChannelType, Collection, Events } from 'discord.js';
import { DiscordBot } from '../../../src/bots/discord/DiscordBot.js';
import { DiscordChatCommand } from '../../../src/bots/discord/commands/messages/DiscordChatCommand.js';
import { DiscordCommandDispatcher } from '../../../src/bots/discord/dispatchers/DiscordCommandDispatcher.js';
import { DiscordTextCommandHandler } from '../../../src/bots/discord/handlers/messages/DiscordTextCommandHandler.js';
import { MediatorFactory } from '../../../src/factories/MediatorFactory.js';
import type { DiscordMessageHandlerContext } from '../../../src/bots/discord/handlers/contexts/DiscordMessageHandlerContext.js';
import { logger, runChatFixture, session } from '../services/fixtures/RunChatFixture.js';

for (const scenario of [
  { name: 'linked DM', channelType: ChannelType.DM, linked: true, dispatch: true },
  { name: 'unlinked DM', channelType: ChannelType.DM, linked: false, dispatch: false },
  {
    name: 'unaddressed server message',
    channelType: ChannelType.GuildText,
    linked: true,
    dispatch: false,
  },
  { name: 'unaddressed group DM', channelType: ChannelType.GroupDM, linked: true, dispatch: false },
]) {
  test(`plain Discord ${scenario.name} preserves addressing and linked-account authorization`, async (t) => {
    const fixture = await runChatFixture(t, { existingConversation: false });
    const replies: unknown[] = [];
    const mediator = {
      async sendMessageToClient(output: unknown) {
        replies.push(output);
      },
    };
    const dispatcher = new DiscordCommandDispatcher(logger, new MediatorFactory(mediator), [
      new DiscordChatCommand(logger, fixture.service),
    ]);
    const handler = new DiscordTextCommandHandler(dispatcher, logger);
    const client = Object.assign(new EventEmitter(), {
      user: { id: '123' },
      async login() {
        queueMicrotask(() => client.emit(Events.ClientReady));
      },
      async destroy() {},
    });
    let exchanges = 0;
    const bot = new DiscordBot(
      {
        canHandle: () => true,
        handle: (context: DiscordMessageHandlerContext) => handler.handle(context),
      } as never,
      {} as never,
      logger,
      { connect() {}, disconnect() {} } as never,
      {
        async lookupExternalUser() {
          exchanges++;

          return scenario.linked
            ? { linked: true, id: session.userId, session }
            : { linked: false };
        },
      } as never,
      { async leaveVoiceChannel() {} } as never,
    );

    Object.assign(bot, { client });
    t.mock.method(bot, 'registerCommands', async () => {});
    t.after(() => bot.stop());
    await bot.start();

    const callback = client.listeners('messageCreate')[0];

    await Reflect.apply(callback, client, [
      {
        content: 'hello world\n  keep this indentation',
        client,
        author: { id: session.providerUserId, bot: false },
        mentions: { users: { has: () => false } },
        reference: null,
        attachments: new Collection(),
        channel: {
          id: 'direct-channel',
          type: scenario.channelType,
          isThread: () => false,
          async sendTyping() {},
          async send(payload: { content: string }) {
            replies.push(payload.content);
          },
        },
      },
    ]);

    const run = fixture.requests.find((request) => request.path.endsWith('/runs'));

    if (scenario.dispatch) {
      assert.deepEqual(run?.body.content, [
        { type: 'text', text: 'hello world\n  keep this indentation' },
      ]);
      assert.equal(run?.authorization, 'Bearer delegated-fixture-token');
      assert.deepEqual(replies, ['Canonical answer']);
    } else {
      assert.equal(run, undefined);
      assert.deepEqual(fixture.requests, []);
      assert.equal(replies.length, scenario.linked ? 0 : 1);

      if (!scenario.linked) assert.match(String(replies[0]), /not linked/);
    }

    assert.equal(exchanges, scenario.channelType === ChannelType.DM ? 1 : 0);
  });
}
