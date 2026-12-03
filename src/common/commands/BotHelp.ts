import type { BotExternalProvider } from '../../services/AuthService.js';

export function botHelpText(provider: BotExternalProvider): string {
  const prefix = provider === 'telegram' ? '/' : '!';
  const chatInstructions = {
    discord: 'In a DM, send a message. In a server, mention GAIA or reply to its message.',
    slack: 'In a DM, send a message. In a channel or thread, mention GAIA.',
    telegram: 'Send a message, a photo with a caption, or a voice note.',
  };
  const commands = [`${prefix}chat <message> — Chat with GAIA.`];

  if (provider !== 'slack') {
    commands.push(`${prefix}image <prompt> — Generate an image.`);
  }

  commands.push(`${prefix}link — Link your GAIA account in a private chat.`);

  if (provider === 'discord') {
    commands.push('!unlink — Open GAIA to confirm unlinking your Discord account.');
  }

  commands.push(
    `${prefix}model — Show the current model and all available model IDs.`,
    `${prefix}model <id> — Change this conversation's model.`,
    `${prefix}models — List all available model IDs privately.`,
    `${prefix}clear — Review and confirm clearing conversation context.`,
    `${prefix}stop — Stop the current request.`,
    `${prefix}open — Open this conversation in GAIA.`,
    `${prefix}help — Show this guide.`,
  );

  if (provider === 'discord') {
    commands.push('!join — Start a voice call. GAIA listens to you and replies to the channel.', '!leave — End your voice call.');
  }

  const platformNotes = {
    discord:
      'Image and audio attachments can accompany chat. You can also use Discord slash commands for chat, images, and conversation controls.',
    slack:
      'Use /gaia help for native conversation controls. Image and audio attachments can accompany chat.',
    telegram:
      'Image and audio attachments can accompany chat. Commands also appear in Telegram’s menu.',
  };

  return [
    'Chat with GAIA',
    chatInstructions[provider],
    '',
    'Commands',
    ...commands,
    '',
    platformNotes[provider],
    'Active replies include Stop and private approval controls. Only the requesting linked user can use their buttons.',
  ].join('\n');
}
