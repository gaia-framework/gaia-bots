import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { MessageFlags } from 'discord.js';
import { createDiscordResponder } from '../../../src/bots/discord/interactions/DiscordResponder.js';
import { createSlackResponder } from '../../../src/bots/slack/interactions/SlackResponder.js';
import { createTelegramResponder } from '../../../src/bots/telegram/interactions/TelegramResponder.js';
import type { BotResponder } from '../../../src/common/interactive/BotResponder.js';

for (const provider of ['discord', 'slack', 'telegram'] as const) {
  test(`${provider} splits a full model catalog privately without dropping Unicode or exposing controls early`, async () => {
    const received: { text: string; controls: number }[] = [];
    const catalog = Array.from({ length: 300 }, (_, index) => `provider/model-${index}-🌍`).join(
      '\n',
    );
    const view = {
      text: catalog,
      buttons: [{ label: 'Open in GAIA', url: 'https://gaia.example' }],
    };
    let responder: BotResponder;
    let limit: number;

    if (provider === 'discord') {
      limit = 1800;
      responder = createDiscordResponder({
        user: { id: 'owner' },
        channelId: 'C123',
        guildId: 'guild',
        isButton: () => false,
        async followUp(payload: { content: string; components: unknown[]; flags: number }) {
          assert.equal(payload.flags, MessageFlags.Ephemeral);
          received.push({ text: payload.content, controls: payload.components.length });
        },
      } as never);
    } else if (provider === 'slack') {
      limit = 2900;
      responder = createSlackResponder(
        {
          chat: {
            async postEphemeral(payload: {
              channel: string;
              user: string;
              text: string;
              blocks: { type: string }[];
              thread_ts: string;
            }) {
              assert.equal(payload.user, 'owner');
              assert.equal(payload.channel, 'C123');
              assert.equal(payload.thread_ts, '123.45');
              received.push({
                text: payload.text,
                controls: payload.blocks.filter((block) => block.type === 'actions').length,
              });

              return { ok: true };
            },
          },
        } as never,
        'C123',
        'owner',
        false,
        '123.45',
      );
    } else {
      limit = 4096;
      responder = createTelegramResponder(
        {
          api: {
            async sendMessage({
              chat_id,
              text,
              reply_markup,
            }: {
              chat_id: number;
              text: string;
              reply_markup: { inline_keyboard: unknown[] };
            }) {
              assert.equal(chat_id, 123);
              received.push({ text, controls: reply_markup.inline_keyboard.length });
            },
          },
        } as never,
        { chat: { id: -100, type: 'supergroup' }, message_thread_id: 25 } as never,
        123,
      );
    }

    await responder.replyPrivate(view);

    assert.ok(received.length > 1);
    assert.equal(received.map((part) => part.text).join(''), catalog);
    assert.deepEqual(
      received.flatMap((part) => part.text.split('\n').filter(Boolean)),
      catalog.split('\n'),
    );
    assert.ok(
      received.every((part) => part.text.length <= limit && !/[\uD800-\uDBFF]$/.test(part.text)),
    );
    assert.ok(received.slice(0, -1).every((part) => part.controls === 0));
    assert.equal(received.at(-1)?.controls, 1);
  });
}
