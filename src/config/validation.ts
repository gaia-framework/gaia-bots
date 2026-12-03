import { config } from './config.js';

export class BotConfigurationError extends Error { }

export type BotPlatform = 'discord' | 'telegram' | 'slack';

/** Validate only a starting adapter. Errors contain field names, never credential values. */
export function validateBotConfig(platform: BotPlatform, settings = config): void {
  if (!settings.gaiaFrameworkApiKey.trim()) throw new BotConfigurationError('GAIA_FRAMEWORK_API_KEY is required');

  let url: URL;

  try {
    url = new URL(settings.gaiaFrameworkApiBaseUrl);
  } catch {
    throw new BotConfigurationError('GAIA_FRAMEWORK_API_BASE_URL must be an HTTP(S) URL');
  }

  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new BotConfigurationError('GAIA_FRAMEWORK_API_BASE_URL must be an HTTP(S) URL without credentials, query, or fragment');
  }

  const path = settings.gaiaFrameworkApiBasePath;

  if (path && (!path.startsWith('/') || /[?#]/.test(path))) {
    throw new BotConfigurationError('GAIA_FRAMEWORK_API_BASE_PATH must be empty or a path starting with /');
  }

  if (platform === 'discord' && !settings.discordBotToken.trim()) throw new BotConfigurationError('DISCORD_BOT_TOKEN is required');

  if (platform === 'slack' && (!settings.slackBotToken.trim() || !settings.slackAppToken.trim())) {
    throw new BotConfigurationError('SLACK_BOT_OAUTH_TOKEN and SLACK_APP_TOKEN are required');
  }

  if (platform === 'telegram' && !settings.telegramApiKey.trim()) {
    throw new BotConfigurationError('TELEGRAM_API_KEY is required');
  }
}
