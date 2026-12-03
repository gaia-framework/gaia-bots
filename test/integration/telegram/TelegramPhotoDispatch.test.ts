import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';
import { config } from '../../../src/config/config.js';
import { TelegramServiceImpl } from '../../../src/bots/telegram/services/TelegramServiceImpl.js';
import { TelegramChatCommand } from '../../../src/bots/telegram/commands/TelegramChatCommand.js';
import { MAX_IMAGE_BYTES } from '../../../src/services/AttachmentDownload.js';
import { runChatFixture, session, logger } from '../services/fixtures/RunChatFixture.js';

const originalTelegramToken = config.telegramApiKey;

beforeEach(() => { config.telegramApiKey = 'fixture-token'; });
afterEach(() => { config.telegramApiKey = originalTelegramToken; });

const photos = [
  { file_id: 'small', file_unique_id: 's', width: 64, height: 64, file_size: 4 },
  { file_id: 'large', file_unique_id: 'l', width: 1024, height: 768, file_size: 4 },
];

test('Telegram sends one suitable photo as bytes through the SDK without exposing its download token', async t => {
  const f = await runChatFixture(t, { status: 'completed' });
  const telegram = new TelegramServiceImpl(logger);
  const selected: string[] = [];

  telegram.getBot().getFileLink = async id => {
    selected.push(id);
    return `${f.origin}/file/botfixture-secret/photo.jpg`;
  };

  const command = new TelegramChatCommand(telegram, logger, f.service);
  const result = await command.execute({
    userId: session.userId,
    botSession: session,
    message: { message_id: 1, date: 1, chat: { id: 123, type: 'private' }, photo: photos, caption: 'Describe this' },
  });
  const run = f.requests.find(request => request.path.endsWith('/runs'));

  assert.deepEqual(selected, ['large']);
  assert.deepEqual(run?.body.content, [
    { type: 'text', text: 'Describe this' },
    { type: 'image', url: `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')}` },
  ]);
  assert.doesNotMatch(JSON.stringify(run?.body), /botfixture-secret|file_id|http:/);
  assert.deepEqual(result, [{ type: 'text', text: 'Canonical answer' }]);
});

test('Telegram chooses a smaller variant when the largest exceeds the limit', async () => {
  const service = new TelegramServiceImpl(logger);
  let selected = '';

  service.getBot().getFileLink = async id => {
    selected = id;
    throw new Error('https://telegram.test/botfixture-secret');
  };

  await assert.rejects(service.downloadPhoto([
    photos[0], { ...photos[1], file_size: MAX_IMAGE_BYTES + 1 },
  ]), error => error instanceof Error && !error.message.includes('fixture-secret'));
  assert.equal(selected, 'small');
});

test('Telegram rejects an oversized photo before requesting a download URL', async () => {
  const service = new TelegramServiceImpl(logger);

  service.getBot().getFileLink = async () => { throw new Error('Must not request URL'); };

  await assert.rejects(service.downloadPhoto([{ ...photos[0], file_size: MAX_IMAGE_BYTES + 1 }]), /10 MiB/);
});
