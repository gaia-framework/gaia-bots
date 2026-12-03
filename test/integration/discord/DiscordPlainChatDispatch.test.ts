import assert from 'node:assert/strict';
import test from 'node:test';
import { Collection } from 'discord.js';
import { DiscordTextCommandHandler } from '../../../src/bots/discord/handlers/messages/DiscordTextCommandHandler.js';
import { DiscordCommandDispatcher } from '../../../src/bots/discord/dispatchers/DiscordCommandDispatcher.js';
import { DiscordChatCommand } from '../../../src/bots/discord/commands/messages/DiscordChatCommand.js';
import { isDiscordMessageAddressedToBot } from '../../../src/bots/discord/messages/DiscordMessageAddressing.js';
import type { DiscordMessageHandlerContext } from '../../../src/bots/discord/handlers/contexts/DiscordMessageHandlerContext.js';
import type { MediatorFactory } from '../../../src/factories/MediatorFactory.js';
import { runChatFixture, session, logger } from '../services/fixtures/RunChatFixture.js';

for (const { input, expected } of [
  { input: '<@123> hello world', expected: 'hello world' },
  { input: 'hello world', expected: 'hello world' },
  { input: '<@!123> !CHAT\thello world', expected: 'hello world' },
  { input: ' \t<@123> !CHAT\thello world', expected: 'hello world' },
  { input: '<@456> needs help', expected: '<@456> needs help' },
  { input: '<@!456> needs help', expected: '<@!456> needs help' },
  { input: '<@123> <@456> needs help', expected: '<@456> needs help' },
  { input: 'please ask <@123> and <@456>', expected: 'please ask <@123> and <@456>' },
]) {
  test(`Discord dispatch keeps the full prompt: ${JSON.stringify(input)}`, async t => {
    const f = await runChatFixture(t, { existingConversation: false });
    const replies: unknown[] = [];
    const mediators = {
      getDiscordMediator: () => ({ sendMessageToClient: async (value: unknown) => { replies.push(value); } }),
    } as unknown as MediatorFactory;
    const dispatcher = new DiscordCommandDispatcher(logger, mediators, [new DiscordChatCommand(logger, f.service)]);
    const handler = new DiscordTextCommandHandler(dispatcher, logger);
    const context = {
      userId: session.userId,
      botSession: session,
      message: {
        content: input,
        client: { user: { id: '123' } },
        author: { bot: false },
        mentions: {
          users: {
            has: (id: string) => input.includes(`<@${id}>`) || input.includes(`<@!${id}>`),
          },
        },
        reference: { messageId: 'referenced-bot-message' },
        fetchReference: async () => ({ author: { id: '123' } }),
        attachments: new Collection(),
        channel: { id: 'thread-fixture', name: 'Fixture thread', isThread: () => true, isSendable: () => true, sendTyping: async () => { } },
      },
    } as unknown as DiscordMessageHandlerContext;

    assert.equal(await isDiscordMessageAddressedToBot(context.message, '123'), true);
    assert.equal(handler.canHandle(context), true);
    await handler.handle(context);

    const run = f.requests.find(request => request.path.endsWith('/runs'));
    const conversation = f.requests.find(request => request.method === 'POST' && request.path.endsWith('/conversations'));

    assert.deepEqual(run?.body.content, [{ type: 'text', text: expected }]);
    assert.equal(conversation?.authorization, 'Bearer delegated-fixture-token');
    assert.equal(conversation?.body.sourceConversationId, 'thread-fixture');
    assert.equal(conversation?.body.title, 'Discord thread: Fixture thread');
    assert.deepEqual(replies, ['Canonical answer']);
  });
}
