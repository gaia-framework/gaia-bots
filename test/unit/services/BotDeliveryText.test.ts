import assert from 'node:assert/strict';
import test from 'node:test';
import { BotDeliveryFailure } from '../../../src/services/BotDeliveryClient.js';
import { sendBotDeliveryText } from '../../../src/services/BotDeliveryText.js';

for (const limit of [2000, 4096]) {
  test(`scheduled text preserves Unicode and order within the ${limit}-unit limit`, async () => {
    const text = 'a'.repeat(limit - 1) + '😀' + 'b'.repeat(8000 - limit - 1);
    const sent: string[] = [];
    await sendBotDeliveryText(text, limit, async chunk => { sent.push(chunk); });
    assert.equal(sent.join(''), text);
    assert.ok(sent.every(chunk => chunk.length <= limit && Buffer.from(chunk).toString() === chunk));
    assert.equal(sent[0].length, limit - 1);
    assert.ok(sent.slice(0, -1).every(chunk => chunk.length >= limit - 1));
  });
}

test('completion waits for every platform acknowledgement and sends chunks sequentially', async () => {
  const sent: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let complete = false;
  const pending = sendBotDeliveryText('abcdefgh', 4, async chunk => {
    sent.push(chunk);
    if (sent.length === 1) await gate;
  }).then(() => { complete = true; });
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.deepEqual(sent, ['abcd']);
  assert.equal(complete, false);
  release();
  await pending;
  assert.deepEqual(sent, ['abcd', 'efgh']);
  assert.equal(complete, true);
});

test('a first-chunk rejection preserves retryable not-sent classification', async () => {
  await assert.rejects(sendBotDeliveryText('abcdef', 3, async () => { throw { status: 429 }; }), error => {
    assert.ok(error instanceof BotDeliveryFailure);
    assert.deepEqual([error.retryable, error.outcome], [true, 'not_sent']);
    return true;
  });
});

test('a rejected later chunk is unknown and non-retryable even for a rate limit', async () => {
  let calls = 0;
  await assert.rejects(sendBotDeliveryText('abcdefghi', 3, async () => {
    if (++calls === 2) throw new BotDeliveryFailure('platform_rate_limited', true, 'not_sent');
  }), error => {
    assert.ok(error instanceof BotDeliveryFailure);
    assert.deepEqual([error.code, error.retryable, error.outcome], ['platform_partial_delivery', false, 'unknown']);
    return true;
  });
  assert.equal(calls, 2);
});
