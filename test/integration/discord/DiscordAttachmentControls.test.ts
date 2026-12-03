import 'reflect-metadata';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { Collection } from 'discord.js';
import { DiscordCommandDispatcher } from '../../../src/bots/discord/dispatchers/DiscordCommandDispatcher.js';
import type { DiscordMessageHandlerContext } from '../../../src/bots/discord/handlers/contexts/DiscordMessageHandlerContext.js';
import { DiscordTextFileHandler } from '../../../src/bots/discord/handlers/messages/DiscordTextFileHandler.js';
import { MediatorFactory } from '../../../src/factories/MediatorFactory.js';
import {
  captureResponder,
  interactiveFixture,
} from '../interactive/fixtures/InteractiveBotFixture.js';

const logger = { info() {}, warn() {}, error() {}, debug() {} };

for (const prefix of ['!assistants', '!newassistant']) {
  test(`removed Discord ${prefix} gives help without calling GAIA`, async (t) => {
    const fixture = await interactiveFixture(t);
    const outputs: unknown[] = [];
    const dispatcher = new DiscordCommandDispatcher(
      logger,
      new MediatorFactory({
        async sendMessageToClient(output: unknown) {
          outputs.push(output);
        },
      }),
      [],
      fixture.service,
    );

    await dispatcher.execute(prefix, {
      message: { content: prefix },
      botSession: fixture.session,
    } as DiscordMessageHandlerContext);

    assert.deepEqual(outputs, ['That command is not supported. Use !help for available commands.']);
    assert.deepEqual(fixture.requests, []);
    assert.equal(dispatcher.hasCommand(prefix), false);
  });
}

test('Discord shared controls do not fall back to legacy commands without linked interaction context', async (t) => {
  const fixture = await interactiveFixture(t);
  let legacyClears = 0;
  const dispatcher = new DiscordCommandDispatcher(
    logger,
    new MediatorFactory(),
    [
      {
        prefix: '!clear',
        async execute() {
          legacyClears++;
        },
      },
    ],
    fixture.service,
  );

  await assert.rejects(
    dispatcher.execute('!clear', {
      message: { content: '!clear' },
      botSession: fixture.session,
    } as DiscordMessageHandlerContext),
    /linked interaction context/,
  );

  assert.equal(legacyClears, 0);
});

for (const command of ['!clear', '!open'] as const) {
  test(`Discord text attachment ${command} uses shared private controls without a dedicated command`, async (t) => {
    const fixture = await interactiveFixture(t);
    const capture = captureResponder(true);
    const reference = { source: 'discord', sourceConversationId: 'thread-id' };
    const interactive = fixture.service.context(fixture.session, reference, capture.responder);
    const server = createServer((_request, response) => response.end(command));

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    t.after(() => {
      server.closeAllConnections();
      server.close();
    });

    const address = server.address();

    assert.ok(address && typeof address !== 'string');

    const outputs: unknown[] = [];
    const mediator = {
      async sendMessageToClient(output: unknown) {
        outputs.push(output);
      },
    };
    const dispatcher = new DiscordCommandDispatcher(
      logger,
      new MediatorFactory(mediator),
      [],
      fixture.service,
    );
    const handler = new DiscordTextFileHandler(dispatcher, logger, mediator);
    const context = {
      userId: fixture.session.userId,
      botSession: fixture.session,
      interactive,
      message: {
        content: '<@123>',
        client: { user: { id: '123' } },
        attachments: new Collection([
          [
            'file',
            {
              name: 'command.txt',
              size: Buffer.byteLength(command),
              url: `http://127.0.0.1:${address.port}/command.txt`,
            },
          ],
        ]),
        channel: {
          id: 'thread-id',
          name: 'Test thread',
          isThread: () => true,
          async sendTyping() {},
        },
      },
    } as unknown as DiscordMessageHandlerContext;

    await handler.handle(context);

    assert.deepEqual(outputs, []);
    assert.equal(fixture.requests.filter((request) => request.path.endsWith('/clear')).length, 0);

    if (command === '!open') {
      assert.match(capture.privateReplies.at(-1)?.text ?? '', /Open this conversation/);

      return;
    }

    const confirmation = capture.privateReplies.at(-1);
    const clear = confirmation?.buttons?.find((button) => button.label === 'Clear context');

    assert.match(confirmation?.text ?? '', /Clear the GAIA context/);
    assert.ok(clear?.actionId);

    await fixture.service.action(
      clear.actionId,
      'discord',
      fixture.session.providerUserId,
      capture.responder,
    );

    assert.match(capture.privateReplies.at(-1)?.text ?? '', /Stop the active request/);
    assert.equal(fixture.requests.filter((request) => request.path.endsWith('/clear')).length, 0);

    fixture.complete();

    await fixture.service.action(
      clear.actionId,
      'discord',
      fixture.session.providerUserId,
      capture.responder,
    );

    assert.equal(fixture.requests.filter((request) => request.path.endsWith('/clear')).length, 1);
  });
}
