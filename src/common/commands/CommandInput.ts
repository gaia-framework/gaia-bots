export function parseCommandInput(text: string) {
  const commandText = text.trim();
  const token = commandText.match(/^\S+/)?.[0] ?? '';
  const explicit = token.startsWith('!');

  return {
    commandText,
    prefix: explicit ? token.toLowerCase() : '!chat',
    argsText: explicit ? commandText.slice(token.length).trim() : commandText,
  };
}

export function commandArguments(text: string, prefix: string): string {
  const parsed = parseCommandInput(text);

  return parsed.prefix === prefix.toLowerCase() ? parsed.argsText : parsed.commandText;
}

export function commandPrefix(text: string): string {
  return parseCommandInput(text).prefix;
}
