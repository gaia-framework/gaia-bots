import assert from 'node:assert/strict';
import test from 'node:test';
import { Collection, Message, type MessageReplyOptions } from 'discord.js';
import type { RunResultResponse } from '@gaia-framework/core-sdk';
import { DiscordChatCommand } from '../../../src/bots/discord/commands/messages/DiscordChatCommand.js';
import { DiscordCommandDispatcher } from '../../../src/bots/discord/dispatchers/DiscordCommandDispatcher.js';
import { DiscordTextCommandHandler } from '../../../src/bots/discord/handlers/messages/DiscordTextCommandHandler.js';
import { DiscordMediator } from '../../../src/bots/discord/mediators/DiscordMediator.js';
import { MediatorFactory } from '../../../src/factories/MediatorFactory.js';
import { logger, runChatFixture, session } from '../services/fixtures/RunChatFixture.js';

const imageUrl = 'https://example.com/generated-image.png';
const secondImageUrl = 'https://example.com/second-image.png';
const longText = 'a'.repeat(1799) + '😀\n  <@123> image description';
const imageOutput = {
  type: 'image' as const,
  url: imageUrl,
  mediaId: 'image-fixture',
  urlExpiresAt: '2030-01-01T00:00:00.000Z',
};

const scenarios: {
  name: string;
  content: NonNullable<RunResultResponse['message']>['content'];
  expected: string;
  webSources?: unknown;
}[] = [
  {
    name: 'one titled opened source page from search and extraction observations',
    content: [{ type: 'text', text: 'Saved answer' }],
    webSources: { version: 1, entries: [
      { url: 'https://example.com/page#search', title: 'Saved page title', observedKind: 'search_result', citedInAnswer: true },
      { url: 'https://EXAMPLE.COM:443/page#opened', observedKind: 'extracted_page', citedInAnswer: false },
    ] },
    expected: 'Saved answer\nSources:\n[1] Saved page title · Opened\nhttps://example.com/page#opened',
  },
  {
    name: 'canonical source-only snapshot instead of provisional streamed text',
    content: [],
    webSources: { version: 1, entries: [{ url: 'https://example.com/source', citedInAnswer: true }] },
    expected: 'Sources:\n[1] https://example.com/source',
  },
  {
    name: 'image-only result',
    content: [imageOutput],
    expected: imageUrl,
  },
  {
    name: 'long text and multiple images',
    content: [
      { type: 'text', text: longText },
      imageOutput,
      { ...imageOutput, url: secondImageUrl, mediaId: 'second-image-fixture' },
    ],
    expected: `${longText}\n${imageUrl}\n${secondImageUrl}`,
  },
];

for (const scenario of scenarios) {
  for (const mode of ['stream', 'poll', 'recovered-stream'] as const) {
    test(`Discord ${mode} delivers ${scenario.name} through command dispatch`, async t => {
      const fixture = await runChatFixture(t, {
        resultContent: scenario.content,
        resultWebSources: scenario.webSources,
        status: 'completed',
        ...(mode === 'recovered-stream' ? {
          events: 'event: message.delta\ndata: {"delta":"Incomplete draft"}\n\n',
        } : {}),
      });
      const replies: MessageReplyOptions[] = [];
      const message = Object.defineProperties(Object.create(Message.prototype), {
        content: {
          value: `!chat ${mode === 'poll' ? '--poll ' : ''}Draw a picture`,
          writable: true,
        },
        author: { value: { bot: false } },
        attachments: { value: new Collection() },
        guild: { value: { id: 'guild-fixture' } },
        channel: {
          value: {
            id: 'thread-fixture',
            name: 'Fixture thread',
            isThread: () => true,
            isSendable: () => true,
            async sendTyping() { },
          },
        },
        reply: {
          value: async (payload: MessageReplyOptions) => {
            replies.push(payload);
          },
        },
      }) as Message;
      const mediator = new DiscordMediator(logger);
      const dispatcher = new DiscordCommandDispatcher(logger, new MediatorFactory(mediator), [
        new DiscordChatCommand(logger, fixture.service),
      ]);
      const handler = new DiscordTextCommandHandler(dispatcher, logger);

      await handler.handle({ message, userId: session.userId, botSession: session });

      assert.equal(replies.map(reply => reply.content).join(''), scenario.expected);
      assert.ok(replies.every(reply => (reply.content?.length ?? 0) <= 1800));
      assert.ok(replies.every(reply => !/[\uD800-\uDBFF]$/.test(reply.content ?? '')));
      assert.ok(replies.every(reply => JSON.stringify(reply.allowedMentions)
        === '{"parse":[],"repliedUser":false}'));

      const submissions = fixture.requests.filter(request =>
        request.method === 'POST' && request.path.endsWith('/runs'));

      assert.equal(submissions.length, 1);
      assert.equal(submissions[0].body.conversationId, 'conversation-fixture');
      assert.deepEqual(submissions[0].body.content, [{ type: 'text', text: 'Draw a picture' }]);
      assert.ok(fixture.requests.every(request =>
        request.authorization === 'Bearer delegated-fixture-token'));
      assert.equal(fixture.requests.some(request => request.path.endsWith('/events')), mode !== 'poll');
    });
  }
}
