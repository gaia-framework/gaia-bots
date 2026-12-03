export const BOT_CONTROL_COMMANDS = [
  'models',
  'model',
  'clear',
  'stop',
  'status',
  'open',
  'help',
] as const;

export const BOT_MENU_COMMANDS = BOT_CONTROL_COMMANDS.filter((command) => command !== 'status');

export function parseBotControlCommand(
  text: string,
): { name: string; argument: string } | undefined {
  const match = /^[/!]([a-z]+)(?:@[^\s]+)?(?:\s+([\s\S]*))?$/i.exec(text.trim());

  if (!match) return undefined;

  const name = match[1].toLowerCase();
  const supported = [...BOT_CONTROL_COMMANDS, 'cancel'].some((command) => command === name);

  return supported ? { name, argument: match[2]?.trim() ?? '' } : undefined;
}
