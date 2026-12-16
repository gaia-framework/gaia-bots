import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test, { type TestContext } from 'node:test';
import { TelegramPollingClient } from '../../../src/bots/telegram/services/TelegramPollingClient.js';
import { createTelegramResponder } from '../../../src/bots/telegram/interactions/TelegramResponder.js';
import { BotDeliveryFailure } from '../../../src/services/BotDeliveryClient.js';

const logger = { info() {}, warn() {}, error() {}, debug() {} };

async function fixture(t: TestContext, status = 200) {
  const requests: { method: string; params: Record<string, string> }[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];

    for await (const chunk of request) chunks.push(Buffer.from(chunk));

    const method = request.url?.split('/').at(-1) ?? '';
    const params = Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString()));

    requests.push({ method, params });
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(
      JSON.stringify(
        status === 200
          ? {
              ok: true,
              result:
                method === 'getFile'
                  ? {
                      file_id: params.file_id,
                      file_unique_id: 'unique',
                      file_path: 'photos/photo.jpg',
                    }
                  : { message_id: 42, date: 1, chat: { id: -100, type: 'supergroup' } },
            }
          : { ok: false, error_code: status, description: 'private fixture detail' },
      ),
    );
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');

  const address = server.address();

  assert.ok(address && typeof address !== 'string');

  const origin = `http://127.0.0.1:${address.port}`;
  const client = new TelegramPollingClient('fixture-token', logger, { apiRoot: origin });

  t.after(async () => {
    await client.stopPolling({ cancel: true });
    server.closeAllConnections();
    server.close();
  });

  return { client, requests, origin };
}

test('Telegram v2 serializes topic routing, controls, previews, and status edits', async (t) => {
  const { client, requests } = await fixture(t);
  const responder = createTelegramResponder(
    client,
    {
      message_id: 1,
      date: 1,
      chat: { id: -100, type: 'supergroup', title: 'Fixture' },
      message_thread_id: 25,
    },
    123,
  );
  const status = await responder.post({
    text: 'Working…',
    buttons: [{ label: 'Stop', actionId: 'gaia:opaque' }],
  });

  await status.update({ text: 'Finished', buttons: [] });
  await responder.deliver([{ type: 'text', text: 'Answer' }]);
  await responder.replyPrivate({ text: 'Private action' });

  assert.deepEqual(
    requests.map((request) => request.method),
    ['sendMessage', 'editMessageText', 'sendMessage', 'sendMessage'],
  );
  assert.equal(requests[0].params.chat_id, '-100');
  assert.equal(requests[0].params.message_thread_id, '25');
  assert.deepEqual(JSON.parse(requests[0].params.link_preview_options), { is_disabled: true });
  assert.deepEqual(JSON.parse(requests[0].params.reply_markup), {
    inline_keyboard: [[{ text: 'Stop', callback_data: 'gaia:opaque' }]],
  });
  assert.equal(requests[1].params.message_id, '42');
  assert.equal(requests[1].params.text, 'Finished');
  assert.deepEqual(JSON.parse(requests[1].params.reply_markup), { inline_keyboard: [] });
  assert.equal(requests[2].params.message_thread_id, '25');
  assert.equal(requests[3].params.chat_id, '123');
  assert.equal(requests[3].params.message_thread_id, undefined);
});

test('Telegram v2 never retries an uncertain server-side send', async (t) => {
  const { client, requests } = await fixture(t, 503);
  const responder = createTelegramResponder(
    client,
    {
      message_id: 1,
      date: 1,
      chat: { id: 123, type: 'private', first_name: 'Fixture' },
    },
    123,
  );

  await assert.rejects(responder.deliver([{ type: 'text', text: 'Send once' }]), (error) => {
    assert.ok(error instanceof BotDeliveryFailure);
    assert.equal(error.retryable, false);
    assert.equal(error.outcome, 'unknown');

    return true;
  });
  assert.equal(requests.length, 1);
});

test('Telegram v2 resolves a file path through getFile without submitting its token to GAIA', async (t) => {
  const { client, requests, origin } = await fixture(t);

  assert.equal(
    await client.getFileLink('photo-id'),
    `${origin}/file/botfixture-token/photos/photo.jpg`,
  );
  assert.deepEqual(requests, [{ method: 'getFile', params: { file_id: 'photo-id' } }]);
});

test('Telegram file links preserve a custom base path and strip only trailing slashes', async t => {
  const { origin } = await fixture(t);
  const root = `${origin}/gateway//telegram`;
  const client = new TelegramPollingClient('fixture-token', logger, { apiRoot: `${root}///` });

  assert.equal(await client.getFileLink('photo-id'), `${root}/file/botfixture-token/photos/photo.jpg`);
});
