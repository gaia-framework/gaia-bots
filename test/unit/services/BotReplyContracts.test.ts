import assert from 'node:assert/strict';
import test from 'node:test';
import { discordText } from '../../../src/bots/discord/messages/DiscordText.js';
import { normalizeBotOutput } from '../../../src/common/mediator/BotOutput.js';
import { classifyPlatformDeliveryFailure } from '../../../src/services/BotDeliveryClient.js';
import { runChatFailureFromPayload } from '../../../src/services/RunChatService.js';

test('a longer Discord closing fence protects only the literal link', () => {
  const url = 'https://example.test/guide';
  const link = `[${url}](${url})`;
  const literal = ['  ~~~example', link, ' ~~~~\t'].join('\r\n');

  assert.equal(discordText(`${literal}\r\n${link}`), `${literal}\r\n<${url}>`);
});

test('nested outputs preserve message precedence and filter non-string image entries', () => {
  const answer = normalizeBotOutput({
    content: [
      { type: 'text', message: '', text: 'ignored' },
      { type: 'text', text: { value: 'answer' } },
      { type: 'image', message: { images: [null, 'image-a', 4, 'image-b'] }, url: 'ignored' },
      { type: 'reasoning', text: 'private' },
    ],
  });

  assert.deepEqual(answer, [
    { type: 'text', text: 'answer' },
    { type: 'image', url: 'image-a' },
    { type: 'image', url: 'image-b' },
  ]);
});

test('typed Run fields override conflicting compatibility fields including false and empty values', () => {
  const failure = runChatFailureFromPayload({
    errorCode: 'stopped', code: 'other',
    errorMessage: '', message: 'ignored',
    errorRetryable: false, retryable: true,
  });

  assert.deepEqual([failure.code, failure.message, failure.retryable], ['stopped', '', false]);
});

test('the first numeric transport status wins when platform response shapes overlap', () => {
  const blocked = classifyPlatformDeliveryFailure({ errorCode: '429', status: 403, response: { statusCode: 429 } });
  const limited = classifyPlatformDeliveryFailure({ errorCode: 429, status: 403, statusCode: 404 });

  assert.equal(blocked.code, 'platform_target_unavailable');
  assert.equal(limited.code, 'platform_rate_limited');
});
