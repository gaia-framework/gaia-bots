import { ChannelType, type Message } from 'discord.js';

export async function isDiscordMessageAddressedToBot(
  message: Message,
  botUserId: string,
): Promise<boolean> {
  if (message.channel.type === ChannelType.DM) {
    return true;
  }

  if (message.content.trimStart().startsWith('!')) {
    return true;
  }

  if (message.mentions.users.has(botUserId)) {
    return true;
  }

  if (!message.reference?.messageId) {
    return false;
  }

  try {
    const referencedMessage = await message.fetchReference();
    return referencedMessage.author.id === botUserId;
  } catch {
    return false;
  }
}
