import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { Collection } from 'discord.js';
import { DiscordChatCommand } from '../../../src/bots/discord/commands/messages/DiscordChatCommand.js';
import { DiscordCommandDispatcher } from '../../../src/bots/discord/dispatchers/DiscordCommandDispatcher.js';
import { DiscordAudioFileHandler } from '../../../src/bots/discord/handlers/messages/DiscordAudioFileHandler.js';
import { DiscordTextCommandHandler } from '../../../src/bots/discord/handlers/messages/DiscordTextCommandHandler.js';
import { DiscordTextFileHandler } from '../../../src/bots/discord/handlers/messages/DiscordTextFileHandler.js';
import type { DiscordMessageHandlerContext } from '../../../src/bots/discord/handlers/contexts/DiscordMessageHandlerContext.js';
import { MediatorFactory } from '../../../src/factories/MediatorFactory.js';
import { logger, runChatFixture, session } from '../services/fixtures/RunChatFixture.js';

for (const kind of ['plain', 'text-file', 'audio-file'] as const) {
  for (const failure of ['rejected', 'pending', 'synchronous'] as const) {
    test(`Discord ${kind} dispatches when its typing indicator is ${failure}`, { timeout: 5_000 }, async t => {
      const fixture = await runChatFixture(t, { status: 'completed' });
      const server = createServer((_request, response) => response.end('Fixture attachment text'));

      server.listen(0, '127.0.0.1');
      await new Promise<void>(resolve => server.once('listening', resolve));

      t.after(() => {
        server.closeAllConnections();
        server.close();
      });

      const address = server.address();

      assert.ok(address && typeof address !== 'string');

      let typingCalls = 0;
      let releaseTyping: (() => void) | undefined;
      const sent: unknown[] = [];
      const mediator = { async sendMessageToClient(output: unknown) { sent.push(output); } };
      const dispatcher = new DiscordCommandDispatcher(logger, new MediatorFactory(mediator), [
        new DiscordChatCommand(logger, fixture.service),
      ]);
      const attachment = {
        name: kind === 'text-file' ? 'fixture.txt' : 'fixture.mp3',
        size: 4,
        url: `http://127.0.0.1:${address.port}/attachment`,
      };
      const context = {
        userId: session.userId,
        botSession: session,
        message: {
          content: '!chat --poll Hello',
          author: { bot: false },
          attachments: new Collection(kind === 'plain' ? [] : [['fixture', attachment]]),
          channel: {
            id: 'thread-fixture',
            isThread: () => false,
            isSendable: () => true,
            sendTyping() {
              typingCalls++;

              if (failure === 'synchronous') throw new Error('private typing failure');
              if (failure === 'rejected') return Promise.reject(new Error('private typing failure'));

              return new Promise<void>(resolve => { releaseTyping = resolve; });
            },
          },
        },
      } as unknown as DiscordMessageHandlerContext;

      t.after(() => releaseTyping?.());

      if (kind === 'plain') {
        await new DiscordTextCommandHandler(dispatcher, logger).handle(context);
      } else if (kind === 'text-file') {
        await new DiscordTextFileHandler(dispatcher, logger, mediator).handle(context);
      } else {
        const transcription = {
          async transcribe(_attachment: unknown, received: unknown) {
            assert.equal(received, session);
            return 'Fixture transcript';
          },
        };

        await new DiscordAudioFileHandler(dispatcher, logger, mediator, transcription as never).handle(context);
      }

      assert.equal(typingCalls, 1);
      assert.deepEqual(sent, ['Canonical answer']);
      assert.equal(fixture.requests.filter(request => request.method === 'POST' && request.path.endsWith('/runs')).length, 1);
      assert.ok(fixture.requests.every(request => request.authorization === 'Bearer delegated-fixture-token'));
    });
  }
}
