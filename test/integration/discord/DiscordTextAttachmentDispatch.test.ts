import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { Collection } from 'discord.js';
import { DiscordTextFileHandler } from '../../../src/bots/discord/handlers/messages/DiscordTextFileHandler.js';
import { DiscordCommandDispatcher } from '../../../src/bots/discord/dispatchers/DiscordCommandDispatcher.js';
import { DiscordChatCommand } from '../../../src/bots/discord/commands/messages/DiscordChatCommand.js';
import { MediatorFactory } from '../../../src/factories/MediatorFactory.js';
import type { BotUserSession } from '../../../src/services/AuthService.js';
import type { ExternalConversationReference } from '../../../src/services/ConversationService.js';
import type { DiscordMessageHandlerContext } from '../../../src/bots/discord/handlers/contexts/DiscordMessageHandlerContext.js';
import {
  captureResponder,
  interactiveFixture,
} from '../interactive/fixtures/InteractiveBotFixture.js';

const logger = {
  info() {},
  warn() {},
  debug() {},
  error() {},
};
const body = 'attachment text\n  keep indentation';
const session: BotUserSession = {
  userId: 'canonical-user',
  provider: 'discord',
  providerUserId: 'external-user',
  accessToken: 'fixture-delegated-token',
  expiresAt: Date.now() + 3600_000,
};
const reference: ExternalConversationReference = {
  source: 'discord',
  sourceConversationId: 'thread-id',
  title: 'Discord thread: Test thread',
};

for (const scenario of [
  {
    input: '!chat --poll explain',
    normalized: '!chat --poll explain',
    kind: 'chat',
    argument: 'explain attachment text\n  keep indentation',
  },
  {
    input: '  !chat --poll explain',
    normalized: '!chat --poll explain',
    kind: 'chat',
    argument: 'explain attachment text\n  keep indentation',
  },
  {
    input: '\t!CHAT\t--poll\nexplain',
    normalized: '!chat --poll\nexplain',
    kind: 'chat',
    argument: 'explain attachment text\n  keep indentation',
  },
  {
    input: '<@123> !chat --poll explain',
    normalized: '!chat --poll explain',
    kind: 'chat',
    argument: 'explain attachment text\n  keep indentation',
  },
  {
    input: '<@!123> !CHAT\t--poll\nexplain',
    normalized: '!chat --poll\nexplain',
    kind: 'chat',
    argument: 'explain attachment text\n  keep indentation',
  },
  {
    input: '<@123> !chat --poll <@456> needs help',
    normalized: '!chat --poll <@456> needs help',
    kind: 'chat',
    argument: '<@456> needs help attachment text\n  keep indentation',
  },
  {
    input: ' \t<@123> !MODEL\tfoo',
    normalized: '!model foo',
    kind: 'model',
    argument: 'foo',
  },
  {
    input: '<@123> !chat --poll explain',
    normalized: '!chat --poll explain',
    fileContent: '!model do-not-change',
    kind: 'chat',
    argument: 'explain !model do-not-change',
  },
  {
    input: '!model foo',
    normalized: '!model foo',
    kind: 'model',
    argument: 'foo',
  },
  {
    input: '!model\nfoo',
    normalized: '!model foo',
    kind: 'model',
    argument: 'foo',
  },
  {
    input: '  !MODEL\tfoo',
    normalized: '!model foo',
    kind: 'model',
    argument: 'foo',
  },
  {
    input: '!model \n\tfoo  ',
    normalized: '!model foo',
    kind: 'model',
    argument: 'foo',
  },
  {
    input: ' \t!model\n',
    normalized: '!model',
    kind: 'model',
    argument: 'attachment',
  },
] as const) {
  const fileDescription = 'fileContent' in scenario ? ' with command-like file content' : '';

  test(`text attachment preserves real ${scenario.kind} arguments for ${JSON.stringify(scenario.input)}${fileDescription}`, async (t) => {
    const fixture = await interactiveFixture(t, 'complete', { models: ['foo', 'attachment'] });
    const capture = captureResponder(true);
    const attachmentText = 'fileContent' in scenario ? (scenario.fileContent ?? body) : body;

    const server = createServer((_req, res) => {
      res.end(attachmentText);
    });

    server.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', resolve));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });

    const address = server.address();

    assert.ok(address && typeof address !== 'string');

    const backendCalls: { kind: string; argument: string }[] = [];
    const responses: unknown[] = [];
    const commands = [
      new DiscordChatCommand(logger, {
        async sendMessageWithRunDetailed(
          received: BotUserSession,
          conversation: ExternalConversationReference,
          prompt: string,
        ) {
          assert.equal(received, session);
          assert.deepEqual(conversation, reference);

          backendCalls.push({ kind: 'chat', argument: prompt });

          return {
            runId: 'run-id',
            finalStatus: 'completed',
            content: [{ type: 'text', text: 'Chat response' }],
          };
        },
      } as never),
    ];
    const mediator = {
      async sendMessageToClient(output: unknown) {
        responses.push(output);
      },
    };
    const dispatcher = new DiscordCommandDispatcher(
      logger,
      new MediatorFactory(mediator),
      commands,
      fixture.service,
    );
    const handler = new DiscordTextFileHandler(dispatcher, logger, mediator);
    const context = {
      userId: session.userId,
      botSession: session,
      interactive:
        scenario.kind === 'model'
          ? fixture.service.context(session, reference, capture.responder)
          : undefined,
      message: {
        content: scenario.input,
        client: { user: { id: '123' } },
        attachments: new Collection([
          [
            'file',
            {
              name: 'notes.txt',
              size: Buffer.byteLength(attachmentText),
              url: `http://127.0.0.1:${address.port}/notes.txt`,
            },
          ],
        ]),
        channel: {
          id: 'thread-id',
          name: 'Test thread',
          isThread: () => true,
          isSendable: () => true,
          async sendTyping() {},
        },
      },
    } as unknown as DiscordMessageHandlerContext;

    await handler.handle(context);

    if (scenario.kind === 'model') {
      const request = fixture.requests.find((request) => request.path.endsWith('/model'));

      assert.deepEqual(request?.body, { model: scenario.argument });
      assert.equal(request?.authorization, 'Bearer fixture-delegated-token');
      assert.equal(
        capture.privateReplies.at(-1)?.text,
        `Conversation model changed to ${scenario.argument}.`,
      );
      assert.deepEqual(responses, []);
    } else {
      assert.deepEqual(backendCalls, [{ kind: 'chat', argument: scenario.argument }]);
      assert.deepEqual(responses, ['Chat response']);
    }
    assert.equal(
      context.message.content,
      `${scenario.normalized} ${attachmentText}`,
      'attachment content must retain its whitespace',
    );
  });
}
