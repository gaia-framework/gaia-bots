import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { Events } from 'discord.js';
import { DiscordBot } from '../../../src/bots/discord/DiscordBot.js';
import { TelegramBot } from '../../../src/bots/telegram/TelegramBot.js';
import { SlackBot } from '../../../src/bots/slack/SlackBot.js';
import { BotDeliveryFailure, type BotDeliveryHandler } from '../../../src/services/BotDeliveryClient.js';

const logger = {
  info() { },
  warn() { },
  debug() { },
  error() { }
};

for (const platform of ['discord', 'telegram'] as const) {
  for (const failSecond of [false, true]) {
    test(`${platform} schedules split at the platform limit and classify partial failure=${failSecond}`, async () => {
      let deliver: BotDeliveryHandler | undefined;
      const botDeliveryClient = {
        connect(_platform: string, callback: BotDeliveryHandler) {
          deliver = callback;
        }
      };
      const sent: string[] = [];
      const send = async (text: string) => {
        if (failSecond && sent.length === 1) throw { status: 429 };

        sent.push(text);
      };
      let bot: DiscordBot | TelegramBot;

      if (platform === 'discord') {
        const client = Object.assign(new EventEmitter(), {
          async login() {
            queueMicrotask(() => client.emit(Events.ClientReady));
          },
          channels: {
            async fetch() {
              return {
                isSendable: () => true,
                async send(payload: { content: string; allowedMentions: { parse: string[] } }) {
                  assert.deepEqual(payload.allowedMentions, { parse: [] });

                  await send(payload.content);
                },
              };
            }
          },
        });

        bot = Object.assign(
          Object.create(DiscordBot.prototype),
          {
            client,
            loggerService: logger,
            botDeliveryClient,
            async registerCommands() { }
          }
        );
      } else {
        const client = Object.assign(
          new EventEmitter(),
          {
            api: {
              async getMe() { },
              async sendMessage({ text }: { text: string }) {
                await send(text);
              },
            },
            async startPolling() { },
          }
        );

        bot = Object.assign(Object.create(TelegramBot.prototype), {
          client,
          loggerService: logger,
          botDeliveryClient,
          commandDispatcher: { getTelegramMenuCommands: () => [] },
        });
      }

      await bot.start();

      assert.ok(deliver);

      const text = 'scheduled text '.repeat(571).slice(0, 7994);
      const pending = deliver({
        version: 1,
        deliveryId: 'attempt-1',
        conversationId: 'conversation',
        sourceConversationId: '123456',
        text
      });

      if (failSecond) {
        await assert.rejects(pending, error => {
          assert.ok(error instanceof BotDeliveryFailure);
          assert.deepEqual([error.outcome, error.retryable], ['unknown', false]);

          return true;
        });
        assert.equal(sent.length, 1);
      } else {
        await pending;

        assert.equal(sent.join(''), text);
        assert.ok(sent.every(chunk => chunk.length <= (platform === 'discord' ? 2000 : 4096)));
        assert.equal(sent.length, platform === 'discord' ? 4 : 2);
      }
    });
  }
}

interface SlackInput {
  message: { channel_type: string; channel: string; user: string; text: string; thread_ts?: string };
  event: { channel: string; user: string; text: string; thread_ts?: string };
  say(payload: unknown): Promise<void>;
  client: { users: { info(): Promise<{ user: { real_name: string } }> } };
}

type SlackCallback = (input: SlackInput) => Promise<void>;

for (const eventType of ['dm', 'mention'] as const) {
  for (const failure of ['userinfo', 'identity', 'handler'] as const) {
    test(`Slack ${eventType} ${failure} failure remains in the invoking thread`, async () => {
      let dm: SlackCallback | undefined;
      let mention: SlackCallback | undefined;
      const app = {
        async init() { },
        message(callback: SlackCallback) {
          dm = callback;
        },
        event(_event: string, callback: SlackCallback) {
          mention = callback;
        },
        async start() { },
      };
      const bot: SlackBot = Object.assign(Object.create(SlackBot.prototype), {
        app,
        loggerService: logger,
        botDeliveryClient: {
          connect() { }
        },
        userService: {
          async lookupExternalUser() {
            if (failure === 'identity') throw new Error('private lookup failure');

            return {
              linked: true,
              id: 'canonical-user',
              session: {}
            };
          }
        },
        messageHandler: {
          canHandle: () => true,
          async handle() {
            throw new Error('private handler failure');
          }
        },
      });

      await bot.start();

      const sent: unknown[] = [];
      const event = {
        channel_type: 'im',
        channel: 'channel',
        user: 'external-user',
        text: 'hello',
        thread_ts: '1234.5678'
      };
      const callback = eventType === 'dm' ? dm : mention;

      assert.ok(callback);

      await callback({
        message: event,
        event,
        say: async payload => {
          sent.push(payload);
        },
        client: {
          users: {
            async info() {
              if (failure === 'userinfo') throw new Error('private user failure');

              return { user: { real_name: 'name' } };
            }
          }
        },
      });

      assert.deepEqual(
        sent,
        [{ text: 'GAIA could not process that request. Please try again.', thread_ts: event.thread_ts }]
      );
    });
  }
}
