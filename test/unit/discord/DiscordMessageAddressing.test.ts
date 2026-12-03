import assert from 'node:assert/strict';
import test from 'node:test';
import { ChannelType, type Message } from 'discord.js';
import { isDiscordMessageAddressedToBot } from '../../../src/bots/discord/messages/DiscordMessageAddressing.js';

interface MessageFixture {
  channelType?: ChannelType;
  content?: string;
  mentioned?: boolean;
  referencedAuthorId?: string;
  referenceFails?: boolean;
}

function createMessage(fixture: MessageFixture): Message {
  return {
    channel: { type: fixture.channelType ?? ChannelType.GuildText },
    content: fixture.content ?? 'hello',
    mentions: {
      users: {
        has: () => fixture.mentioned ?? false,
      },
    },
    reference:
      fixture.referencedAuthorId || fixture.referenceFails
        ? { messageId: 'referenced-message' }
        : null,
    fetchReference: async () => {
      if (fixture.referenceFails) throw new Error('Unknown message');
      return { author: { id: fixture.referencedAuthorId } };
    },
  } as unknown as Message;
}

test('accepts ordinary DMs while ignoring unaddressed server and group-DM messages', async () => {
  assert.equal(
    await isDiscordMessageAddressedToBot(createMessage({ channelType: ChannelType.DM }), 'bot-1'),
    true,
  );
  assert.equal(
    await isDiscordMessageAddressedToBot(
      createMessage({ channelType: ChannelType.GroupDM }),
      'bot-1',
    ),
    false,
  );
  assert.equal(await isDiscordMessageAddressedToBot(createMessage({}), 'bot-1'), false);
});

test('accepts commands and explicit mentions without resolving a reply', async () => {
  assert.equal(
    await isDiscordMessageAddressedToBot(createMessage({ content: '  !chat hello' }), 'bot-1'),
    true,
  );
  assert.equal(
    await isDiscordMessageAddressedToBot(createMessage({ mentioned: true }), 'bot-1'),
    true,
  );
});

test('accepts a direct reply to the bot without requiring a mention', async () => {
  assert.equal(
    await isDiscordMessageAddressedToBot(createMessage({ referencedAuthorId: 'bot-1' }), 'bot-1'),
    true,
  );
});

test('ignores unrelated replies and safely ignores an unavailable reference', async () => {
  assert.equal(
    await isDiscordMessageAddressedToBot(createMessage({ referencedAuthorId: 'user-2' }), 'bot-1'),
    false,
  );
  assert.equal(
    await isDiscordMessageAddressedToBot(createMessage({ referenceFails: true }), 'bot-1'),
    false,
  );
  assert.equal(await isDiscordMessageAddressedToBot(createMessage({}), 'bot-1'), false);
});
