import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { DiscordJoinCommand } from '../../../src/bots/discord/commands/messages/DiscordJoinCommand.js';
import { DiscordLeaveCommand } from '../../../src/bots/discord/commands/messages/DiscordLeaveCommand.js';
import { DiscordCommandDispatcher } from '../../../src/bots/discord/dispatchers/DiscordCommandDispatcher.js';
import type { DiscordCommandContext } from '../../../src/bots/discord/commands/contexts/DiscordCommandContext.js';
import { MediatorFactory } from '../../../src/factories/MediatorFactory.js';
import type { ConversationService } from '../../../src/services/ConversationService.js';
import type { DiscordVoiceManagerService } from '../../../src/bots/discord/services/DiscordVoiceManagerService.js';

const logger = { info() { }, warn() { }, error() { }, debug() { } };

function commands() {
  const calls: unknown[][] = [];
  const conversations = {
    async findOrCreateConversation(...args: unknown[]) {
      calls.push(['conversation', ...args]);
      return 'fixture-conversation';
    },
  } as unknown as ConversationService;
  const voice = {
    async joinAndPlayAudio(...args: unknown[]) { calls.push(['join', ...args]); },
    leaveOwnedCall(...args: unknown[]) { calls.push(['leave', ...args]); },
  } as unknown as DiscordVoiceManagerService;

  return {
    join: new DiscordJoinCommand(logger, conversations, voice),
    leave: new DiscordLeaveCommand(logger, voice),
    calls,
  };
}

for (const commandName of ['join', 'leave'] as const) {
  for (const scope of ['dm', 'missing-member', 'not-in-voice'] as const) {
    test(`${commandName} returns a validation response for ${scope} without directly sending`, async () => {
      const fixture = commands();
      const context = {
        message: {
          guild: scope === 'dm' ? null : { id: 'fixture-guild' },
          member: scope === 'not-in-voice' ? { voice: { channel: null } } : null,
          reply() { assert.fail('Commands must return output to the awaited dispatcher'); },
        },
      } as unknown as DiscordCommandContext;

      const response = await fixture[commandName].execute(context);

      assert.match(response ?? '', /server|voice channel/);
      assert.deepEqual(fixture.calls, []);
    });
  }

  test(`${commandName} validation delivery rejects through the awaited dispatcher`, async () => {
    const fixture = commands();
    const failure = new Error('Fixture platform send forbidden');
    const dispatcher = new DiscordCommandDispatcher(logger, new MediatorFactory({
      async sendMessageToClient() { throw failure; },
    }), [fixture.join, fixture.leave]);
    const context = {
      message: { guild: { id: 'fixture-guild' }, member: { voice: { channel: null } } },
    } as unknown as DiscordCommandContext;

    await assert.rejects(dispatcher.execute(`!${commandName}`, { ...context }), error => error === failure);
    assert.deepEqual(fixture.calls, []);
  });
}

test('valid voice join retains its linked session and text-thread conversation', async () => {
  const fixture = commands();
  const session = { userId: 'fixture-user', provider: 'discord', providerUserId: 'discord-owner' };
  const channel = { id: 'fixture-thread', name: 'Fixture thread', isThread: () => true };
  const voiceChannel = { id: 'fixture-voice' };
  const context = {
    botSession: session,
    message: { author: { id: 'discord-owner' }, guild: { id: 'fixture-guild' }, member: { voice: { channel: voiceChannel, channelId: voiceChannel.id } }, channel },
  } as unknown as DiscordCommandContext;

  await fixture.join.execute(context);
  await fixture.leave.execute(context);

  assert.deepEqual(fixture.calls, [
    ['conversation', session, { source: 'discord', sourceConversationId: 'fixture-thread', title: 'Discord thread: Fixture thread' }],
    ['join', voiceChannel, 'fixture-conversation', session, channel],
    ['leave', session, 'fixture-guild'],
  ]);
});

test('a mismatched external identity cannot join or end a call', async () => {
  const fixture = commands();
  const context = {
    botSession: { provider: 'discord', providerUserId: 'someone-else', userId: 'gaia-owner' },
    message: {
      author: { id: 'discord-speaker' }, guild: { id: 'guild' },
      member: { voice: { channel: { id: 'voice' }, channelId: 'voice' } },
      channel: { id: 'text', isThread: () => false },
    },
  } as unknown as DiscordCommandContext;

  assert.match(await fixture.join.execute(context) ?? '', /Link your Discord account/);
  assert.match(await fixture.leave.execute(context) ?? '', /linked Discord user/);
  assert.deepEqual(fixture.calls, []);
});
