import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { Events } from 'discord.js';
import { DiscordBot } from '../../../src/bots/discord/DiscordBot.js';
import { TelegramBot } from '../../../src/bots/telegram/TelegramBot.js';
import { sendBotDeliveryText } from '../../../src/services/BotDeliveryText.js';

const logger = { info() { }, warn() { }, debug() { }, error() { } };

for (const platform of ['discord', 'telegram'] as const) {
  for (const failure of ['partial', 'uncertain-first-send'] as const) {
    for (const failNotice of [false, true]) {
      test(`${platform} ${failure} avoids replay advice; notice fails=${failNotice}`, async t => {
        const accepted: string[] = [];
        const notices: string[] = [];
        let chunkAttempts = 0;
        let handlerCalls = 0;

        async function send(text: string) {
          if (text.startsWith('x')) {
            chunkAttempts++;

            if (failure === 'uncertain-first-send') throw new Error('Fixture connection closed');
            if (chunkAttempts === 2) throw { status: 403 };

            accepted.push(text);
          } else {
            notices.push(text);

            if (failNotice) throw new Error('Fixture notice send failed');
          }
        }

        const handler = {
          canHandle: () => true,
          async handle() {
            handlerCalls++;
            await sendBotDeliveryText('x'.repeat(5000), platform === 'discord' ? 1800 : 4096, send);
          },
        };
        const users = {
          async lookupExternalUser() {
            return { linked: true, id: 'gaia-user', session: {} };
          },
        };
        const delivery = { connect() { }, disconnect() { } };

        if (platform === 'discord') {
          const client = Object.assign(new EventEmitter(), {
            user: { id: '123' },
            async login() {
              queueMicrotask(() => client.emit(Events.ClientReady));
            },
            async destroy() { },
          });
          const bot = new DiscordBot(
            handler as never,
            {} as never,
            logger,
            delivery as never,
            users as never,
            { async leaveVoiceChannel() { } } as never,
          );

          Object.assign(bot, { client });
          t.mock.method(bot, 'registerCommands', async () => { });
          t.after(() => bot.stop());
          await bot.start();

          const callback = client.listeners('messageCreate')[0];

          assert.ok(callback);
          await Reflect.apply(callback, client, [{
            content: '!chat hello',
            author: { id: 'external-user', bot: false },
            channel: { async send(payload: { content: string }) { await send(payload.content); } },
          }]);
        } else {
          const client = Object.assign(new EventEmitter(), {
            api: {
              async getMe() { },
              async sendChatAction() { },
            },
            async startPolling() { },
            async stopPolling() { },
          });
          const telegram = {
            getBot: () => client,
            async sendMessageToClient(_chatId: string, text: string) {
              await sendBotDeliveryText(text, 4096, send);
            },
          };
          const bot = new TelegramBot(
            handler as never,
            { getTelegramMenuCommands: () => [] } as never,
            telegram as never,
            logger,
            users as never,
            delivery as never,
          );

          t.after(() => bot.stop());
          await bot.start();
          client.emit('message', {
            message_id: 1,
            from: { id: 123, is_bot: false },
            chat: { id: 456, type: 'private' },
            text: '/chat hello',
          });
          await new Promise(resolve => setImmediate(resolve));
        }

        assert.equal(handlerCalls, 1);
        assert.equal(chunkAttempts, failure === 'partial' ? 2 : 1);
        assert.deepEqual(accepted, failure === 'partial'
          ? ['x'.repeat(platform === 'discord' ? 1800 : 4096)] : []);
        assert.equal(notices.length, 1);
        assert.match(notices[0], /could not deliver the complete response/);
        assert.match(notices[0], /Check the conversation in GAIA before retrying/);
        assert.doesNotMatch(notices[0], /Please try again|Fixture/);
      });
    }
  }
}
