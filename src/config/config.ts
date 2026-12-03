import * as dotenv from 'dotenv';

dotenv.config({ quiet: true });

export const config = {
  defaultConversationModel: process.env.GAIA_BOTS_DEFAULT_MODEL?.trim() || 'openai/gpt-5.6-terra',
  gaiaFrameworkApiKey: process.env.GAIA_FRAMEWORK_API_KEY || '',
  gaiaFrameworkApiBaseUrl: process.env.GAIA_FRAMEWORK_API_BASE_URL || '',
  gaiaFrameworkApiBasePath: process.env.GAIA_FRAMEWORK_API_BASE_PATH || '',
  gaiaWebBaseUrl: process.env.GAIA_WEB_BASE_URL?.trim() || '',
  discordBotToken: process.env.DISCORD_BOT_TOKEN || '',
  discordVoice: process.env.DISCORD_VOICE?.trim() || undefined,
  discordBotEnabled: process.env.DISCORD_BOT_ENABLED === 'true',
  telegramBotEnabled: process.env.TELEGRAM_BOT_ENABLED === 'true',
  telegramApiKey: process.env.TELEGRAM_API_KEY || '',
  slackBotEnabled: process.env.SLACK_BOT_ENABLED === 'true',
  slackBotToken: process.env.SLACK_BOT_OAUTH_TOKEN || '',
  slackAppToken: process.env.SLACK_APP_TOKEN || '',
};
