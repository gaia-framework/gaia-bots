import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { SlackBot } from '../../../src/bots/slack/SlackBot.js';
import { BotDeliveryFailure, type BotDeliveryHandler } from '../../../src/services/BotDeliveryClient.js';

for (const failure of ['none', 'second', 'truncated'] as const) {
  test(`Slack scheduled sources retain plain text, links and thread; failure=${failure}`, async () => {
    let deliver: BotDeliveryHandler | undefined;
    const sent: { text: string; channel: string; thread_ts: string; mrkdwn: boolean; unfurl_links: boolean; unfurl_media: boolean }[] = [];
    const app = {
      async init() { }, message() { }, event() { }, async start() { },
      client: {
        chat: {
          async postMessage(payload: typeof sent[number]) {
            if (failure === 'second' && sent.length === 1) throw { status: 429 };

            sent.push(payload);

            return { ok: true, ...(failure === 'truncated' ? { response_metadata: { warnings: ['message_truncated'] } } : {}) };
          }
        }
      },
    };
    const bot: SlackBot = Object.assign(Object.create(SlackBot.prototype), {
      app, loggerService: { info() { }, warn() { }, debug() { }, error() { } },
      botDeliveryClient: { connect(_platform: string, callback: BotDeliveryHandler) { deliver = callback; } },
    });

    await bot.start();
    assert.ok(deliver);

    const link = '[escaped \\[title\\]](https://example.com/source?q=one&v=two)';
    const text = `${'x'.repeat(3980)}${link}\nSources:\n[1] https://example.com/second`;
    const pending = deliver({ version: 1, deliveryId: 'source-fixture', conversationId: 'conversation', sourceConversationId: 'C123456:thread:1234.5678', text });

    if (failure === 'none') {
      await pending;
      assert.equal(sent.map(chunk => chunk.text).join(''), text);
      assert.ok(sent.some(chunk => chunk.text.includes(link)));
      assert.equal(sent.length, 2);
    } else {
      await assert.rejects(pending, error => error instanceof BotDeliveryFailure && error.outcome === 'unknown' && !error.retryable);
      assert.equal(sent.length, 1);
    }

    for (const chunk of sent) {
      assert.ok(chunk.text.length <= 4000);
      assert.equal(chunk.channel, 'C123456');
      assert.equal(chunk.thread_ts, '1234.5678');
      assert.equal(chunk.mrkdwn, false);
      assert.equal(chunk.unfurl_links, false);
      assert.equal(chunk.unfurl_media, false);
    }
  });
}
