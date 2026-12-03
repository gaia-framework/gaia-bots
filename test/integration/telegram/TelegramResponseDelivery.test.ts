import assert from 'node:assert/strict';
import test from 'node:test';
import { createTelegramMessageFixture } from './fixtures/TelegramMessageFixture.js';

for (const first of ['text', 'image'] as const) {
  for (const second of ['text', 'image'] as const) {
    for (const failNotice of [false, true]) {
      test(`Telegram ${first}/${second} partial delivery preserves recovery advice; notice fails=${failNotice}`, async t => {
        const content = [first, second].map((type, index) => type === 'text'
          ? { type, text: `Fixture response ${index + 1}` }
          : { type, url: `https://gaia.example.test/image-${index + 1}.png` });
        const fixture = await createTelegramMessageFixture(t, {
          responseContent: content,
          failDeliveryAt: failNotice ? [2, 3] : [2],
        });

        await fixture.emit({
          message_id: 1,
          date: 1,
          chat: { id: 456, type: 'private' },
          from: { id: 123, is_bot: false, first_name: 'Fixture User' },
          text: 'Hello from Telegram',
        });

        assert.equal(fixture.deliveryAttempts.length, 3);
        assert.deepEqual(fixture.deliveryAttempts.map(attempt => attempt.type), [first, second, 'text']);
        assert.equal(fixture.deliveryAttempts[2].value, 'GAIA could not deliver the complete response. Check the conversation in GAIA before retrying.');
        assert.ok(fixture.deliveryAttempts.every(attempt => attempt.chatId === '456'));
        assert.ok(fixture.deliveryAttempts.every(attempt => !attempt.value.includes('Please try again')));
        assert.equal(fixture.requests.filter(request => request.method === 'POST' && request.url.pathname === '/api/v1/runs').length, 1);
      });
    }
  }
}
