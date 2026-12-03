import 'reflect-metadata';
import assert from 'node:assert/strict';
import { container } from '../../../../src/di/inversify.config.js';
import TYPES from '../../../../src/di/types.js';
import { DiscordBot } from '../../../../src/bots/discord/DiscordBot.js';
import { SlackBot } from '../../../../src/bots/slack/SlackBot.js';
import type { ConfiguredBot } from '../../../../src/bots/ConfiguredBot.js';

assert.ok(container.get(DiscordBot, { autobind: true }) instanceof DiscordBot);
assert.ok(container.get(SlackBot, { autobind: true }) instanceof SlackBot);

const telegram = container.getAll<ConfiguredBot>(TYPES.Bot)
  .find(bot => bot.name === 'telegram');

assert.ok(telegram);
await assert.rejects(telegram.start(), /TELEGRAM_API_KEY/);
process.stdout.write('Other adapters constructed; Telegram configuration failure isolated.');
