import test from 'node:test';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Run inside the final Linux image, with /app as the working directory.
async function load<T>(path: string): Promise<T> {
  return import(pathToFileURL(resolve('build', path)).href);
}

test('production dependency graph constructs every adapter without external services', async t => {
  const settings = {
    GAIA_FRAMEWORK_API_BASE_URL: 'http://127.0.0.1:1',
    GAIA_FRAMEWORK_API_BASE_PATH: '/api/v1',
    GAIA_FRAMEWORK_API_KEY: 'fixture-only',
    DISCORD_BOT_ENABLED: 'true',
    DISCORD_BOT_TOKEN: 'fixture-only',
    TELEGRAM_BOT_ENABLED: 'true',
    TELEGRAM_API_KEY: 'fixture-only',
    SLACK_BOT_ENABLED: 'true',
    SLACK_BOT_OAUTH_TOKEN: 'xoxb-fixture-only',
    SLACK_APP_TOKEN: 'xapp-fixture-only',
  };
  const original = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));

  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  Object.assign(process.env, settings);

  const { container } = await load<typeof import('../../../src/di/inversify.config.js')>('di/inversify.config.js');
  const { DiscordBot } = await load<typeof import('../../../src/bots/discord/DiscordBot.js')>('bots/discord/DiscordBot.js');
  const { TelegramBot } = await load<typeof import('../../../src/bots/telegram/TelegramBot.js')>('bots/telegram/TelegramBot.js');
  const { SlackBot } = await load<typeof import('../../../src/bots/slack/SlackBot.js')>('bots/slack/SlackBot.js');

  container.get(DiscordBot, { autobind: true });
  container.get(TelegramBot, { autobind: true });
  container.get(SlackBot, { autobind: true });
});
