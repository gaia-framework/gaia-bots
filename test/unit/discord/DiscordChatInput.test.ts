import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { Collection } from 'discord.js';
import { DiscordChatCommand } from '../../../src/bots/discord/commands/messages/DiscordChatCommand.js';
import type { DiscordCommandContext } from '../../../src/bots/discord/commands/contexts/DiscordCommandContext.js';
import type { RunChatService } from '../../../src/services/RunChatService.js';

const logger = { info() {}, warn() {}, error() {}, debug() {} };

for (const scenario of [
  {
    input: 'Explain what --help means',
    message: 'Explain what --help means',
    mode: 'stream',
    streaming: false,
  },
  {
    input: 'Explain --force',
    message: 'Explain --force',
    mode: 'stream',
    streaming: false,
  },
  {
    input: 'Review this:\n```js\n  const x = 1;\n```',
    message: 'Review this:\n```js\n  const x = 1;\n```',
    mode: 'stream',
    streaming: false,
  },
  {
    input: '--poll --provider-stream Explain --help',
    message: 'Explain --help',
    mode: 'poll',
    streaming: true,
  },
  {
    input: '--poll\nline one\n  line two',
    message: 'line one\n  line two',
    mode: 'poll',
    streaming: false,
  },
  {
    input: '-- --help is literal',
    message: '--help is literal',
    mode: 'stream',
    streaming: false,
  },
  {
    input: '--poll -- --force',
    message: '--force',
    mode: 'poll',
    streaming: false,
  },
]) {
  test(`Discord chat parses only leading options: ${JSON.stringify(scenario.input)}`, async () => {
    const captured: unknown[] = [];
    const service = {
      async sendMessageWithRunStream(...args: unknown[]) {
        captured.push(['stream', args[2], args[5]]);
        return { text: 'fixture reply', outcome: 'completed' };
      },
      async sendMessageWithRunDetailed(...args: unknown[]) {
        captured.push(['poll', args[2], args[4]]);
        return { finalStatus: 'completed', content: [{ type: 'text', text: 'fixture reply' }] };
      },
    } as unknown as RunChatService;
    const context = {
      userId: 'fixture-user',
      botSession: { userId: 'fixture-user' },
      message: {
        content: '!chat ' + scenario.input,
        attachments: new Collection(),
        channel: { id: 'fixture-channel', isThread: () => false },
      },
    } as unknown as DiscordCommandContext;
    const reply = await new DiscordChatCommand(logger, service).execute(context);

    assert.equal(reply, 'fixture reply');
    assert.deepEqual(captured, [[scenario.mode, scenario.message, scenario.streaming]]);
  });
}

test('unknown leading options and leading help do not start a Run', async () => {
  const command = new DiscordChatCommand(logger, {} as RunChatService);

  for (const [input, pattern] of [
    ['--unknown text', /Unknown flag/],
    ['--help', /!chat <message>/],
  ] as const) {
    const context = {
      userId: 'fixture-user',
      botSession: { userId: 'fixture-user' },
      message: {
        content: '!chat ' + input,
        channel: { id: 'fixture-channel', isThread: () => false },
      },
    } as unknown as DiscordCommandContext;

    assert.match(await command.execute(context), pattern);
  }
});

for (const scenario of [
  {
    content: [{ type: 'text', text: 'Saved partial answer' }],
    notice: 'Generation stopped — partial response.',
    expected: 'Generation stopped — partial response.\n\nSaved partial answer',
  },
  { content: [], notice: 'Generation stopped.', expected: 'Generation stopped.' },
  {
    content: [],
    notice: 'Generation stopped. The saved response could not be loaded.',
    expected: 'Generation stopped. The saved response could not be loaded.',
  },
]) {
  test(`Discord polling renders the cancelled result: ${scenario.notice}`, async () => {
    const service = {
      async sendMessageWithRunDetailed() {
        return {
          finalStatus: 'cancelled',
          content: scenario.content,
          cancellationNotice: scenario.notice,
        };
      },
    } as unknown as RunChatService;
    const context = {
      userId: 'fixture-user',
      botSession: { userId: 'fixture-user' },
      message: {
        content: '!chat --poll fixture prompt',
        attachments: new Collection(),
        channel: { id: 'fixture-channel', isThread: () => false },
      },
    } as unknown as DiscordCommandContext;

    assert.equal(await new DiscordChatCommand(logger, service).execute(context), scenario.expected);
  });
}
