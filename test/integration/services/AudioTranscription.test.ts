import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import { Collection, type Attachment } from 'discord.js';
import { AuthService, type BotUserSession } from '../../../src/services/AuthService.js';
import { AudioTranscriptionService, MAX_AUDIO_ATTACHMENT_BYTES } from '../../../src/services/AudioTranscriptionService.js';
import { DiscordAudioFileHandler } from '../../../src/bots/discord/handlers/messages/DiscordAudioFileHandler.js';
import type { DiscordCommandDispatcher } from '../../../src/bots/discord/dispatchers/DiscordCommandDispatcher.js';
import type { DiscordMessageHandlerContext } from '../../../src/bots/discord/handlers/contexts/DiscordMessageHandlerContext.js';
import type { LoggerService } from '../../../src/services/interfaces/LoggerService.js';
import type { Mediator } from '../../../src/common/mediator/index.js';

const session: BotUserSession = {
  userId: 'canonical-user', provider: 'discord', providerUserId: 'external-user',
  accessToken: 'delegated-user-token', expiresAt: Date.now() + 3600_000,
};
const logger: LoggerService = { info() {}, warn() {}, debug() {}, error() {} };
const attachment = (name = 'sample.mp3', size = 4) => ({
  name, size, url: `https://cdn.discord.test/${name}`, contentType: 'audio/mpeg',
});

function transcriptionService() {
  return new AudioTranscriptionService(new AuthService(logger), new GaiaFrameworkClient({
    endpoint: 'https://backend.invalid/api/v1',
  }));
}

function handlerContext(names = ['sample.mp3']): DiscordMessageHandlerContext {
  return {
    userId: session.userId, botSession: session,
    message: {
      content: '!chat',
      attachments: new Collection(names.map((name, index) => [String(index), attachment(name) as Attachment])),
      channel: { id: 'thread-channel', isSendable: () => true, sendTyping: async () => undefined },
    },
  } as unknown as DiscordMessageHandlerContext;
}

function handler(service = transcriptionService()) {
  const dispatched: DiscordMessageHandlerContext[] = [];
  const notices: string[] = [];
  const errors: string[] = [];
  return {
    dispatched, notices, errors,
    handler: new DiscordAudioFileHandler({
      execute: async (prefix: string, context: DiscordMessageHandlerContext) => {
        assert.equal(prefix, '!chat');
        dispatched.push(context);
      },
    } as unknown as DiscordCommandDispatcher, { ...logger, error: message => { errors.push(message); } }, {
      sendMessageToClient: async (message: string) => { notices.push(message); },
    } as unknown as Mediator, service),
  };
}

test('uploads the original filename and bytes through the published SDK using the delegated bearer', async () => {
  const originalFetch = global.fetch;
  let uploads = 0;
  global.fetch = async (input, init) => {
    if (String(input).startsWith('https://cdn.discord.test/')) return new Response('opus');
    assert.equal(String(input), 'https://backend.invalid/api/v1/audio/speech/stt/recognize');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer delegated-user-token');
    assert.ok(init?.signal instanceof AbortSignal);
    const form = init?.body as FormData;
    const file = form.get('file') as File;
    assert.equal(file.name, 'sample.mp3');
    assert.equal(file.type, 'audio/mpeg');
    assert.equal(await file.text(), 'opus');
    assert.equal(form.get('audio'), null);
    uploads++;
    return Response.json({ text: '  A real transcript.  ' });
  };
  try {
    assert.equal(await transcriptionService().transcribe(attachment(), session), 'A real transcript.');
    assert.equal(uploads, 1);
  } finally { global.fetch = originalFetch; }
});

test('rejects empty or oversized metadata before downloading', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => { throw new Error('Must not download'); };
  try {
    for (const size of [0, MAX_AUDIO_ATTACHMENT_BYTES + 1]) {
      await assert.rejects(transcriptionService().transcribe(attachment('sample.mp3', size), session), /upload limit/);
    }
  } finally { global.fetch = originalFetch; }
});

test('bounds actual streamed bytes even when content-length is missing or false', async () => {
  const originalFetch = global.fetch;
  let cancelled = false;
  global.fetch = async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(16 * 1024 * 1024)); },
    cancel() { cancelled = true; },
  }), { headers: { 'content-length': '4' } });
  try {
    await assert.rejects(transcriptionService().transcribe(attachment(), session), /upload limit/);
    assert.equal(cancelled, true);
  } finally { global.fetch = originalFetch; }
});

test('rejects failed downloads, oversized declared bodies, and empty bodies without calling speech', async () => {
  const originalFetch = global.fetch;
  try {
    for (const response of [
      new Response('private CDN error', { status: 403 }),
      new Response('data', { headers: { 'content-length': String(MAX_AUDIO_ATTACHMENT_BYTES + 1) } }),
      new Response(''),
    ]) {
      global.fetch = async input => {
        assert.match(String(input), /cdn.discord.test/);
        return response;
      };
      await assert.rejects(transcriptionService().transcribe(attachment(), session));
    }
  } finally { global.fetch = originalFetch; }
});

test('MP3, MP4, and WAV attachments all reach transcription in order and retain the invoking context', async () => {
  const originalFetch = global.fetch;
  let uploads = 0;
  global.fetch = async input => String(input).startsWith('https://cdn.discord.test/')
    ? new Response('data') : Response.json({ text: `Transcript ${++uploads}` });
  try {
    const fixture = handler();
    const context = handlerContext(['SAMPLE.MP3', 'sample.mp4', 'sample.wav']);
    assert.equal(fixture.handler.canHandle(context), true);
    await fixture.handler.handle(context);
    assert.equal(uploads, 3);
    assert.deepEqual(fixture.notices, []);
    assert.equal(fixture.dispatched[0], context);
    assert.equal(context.botSession, session);
    assert.equal(context.message.channel.id, 'thread-channel');
    assert.equal(context.message.content, '!chat Summarize transcription:\nTranscript 1\n\nTranscript 2\n\nTranscript 3');
  } finally { global.fetch = originalFetch; }
});

test('empty transcripts and backend failures never dispatch placeholder chat or reveal provider details', async () => {
  const originalFetch = global.fetch;
  try {
    for (const result of [Response.json({ text: ' ' }), new Response('private provider payload', { status: 500 })]) {
      global.fetch = async input => String(input).startsWith('https://cdn.discord.test/') ? new Response('data') : result;
      const fixture = handler();
      const context = handlerContext();
      await fixture.handler.handle(context);
      assert.equal(fixture.dispatched.length, 0);
      assert.equal(context.message.content, '!chat');
      assert.equal(fixture.notices.length, 1);
      assert.ok(!JSON.stringify([fixture.notices, fixture.errors]).includes('private'));
    }
  } finally { global.fetch = originalFetch; }
});

test('requires a linked session and leaves unsupported or mixed attachments for other handlers', async () => {
  const fixture = handler();
  const context = handlerContext();
  context.botSession = undefined;
  await fixture.handler.handle(context);
  assert.equal(fixture.dispatched.length, 0);
  assert.equal(fixture.notices.length, 1);
  assert.equal(fixture.handler.canHandle(handlerContext([])), false);
  assert.equal(fixture.handler.canHandle(handlerContext(['sample.mp3', 'notes.txt'])), false);
});

test('refreshes a rejected delegated session once with the published SpeechClient and reuses the download', async () => {
  const originalFetch = global.fetch;
  let exchanges = 0;
  let downloads = 0;
  let uploads = 0;
  global.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/auth/external-session-exchanges')) {
      return Response.json({ linked: true, user: { id: session.userId }, access_token: `delegated-${++exchanges}`, expires_in: 900 });
    }
    if (url.startsWith('https://cdn.discord.test/')) {
      downloads++;
      return new Response('data');
    }
    uploads++;
    assert.equal(new Headers(init?.headers).get('Authorization'), `Bearer delegated-${uploads}`);
    return uploads === 1 ? new Response('', { status: 401, statusText: 'Unauthorized' }) : Response.json({ text: 'Refreshed transcript' });
  };
  try {
    const auth = new AuthService(logger);
    const linked = await auth.exchangeExternalUser('discord', session.providerUserId);
    assert.ok(linked);
    const service = new AudioTranscriptionService(auth, new GaiaFrameworkClient({ endpoint: 'https://backend.invalid/api/v1' }));
    assert.equal(await service.transcribe(attachment(), linked), 'Refreshed transcript');
    assert.deepEqual({ exchanges, downloads, uploads }, { exchanges: 2, downloads: 1, uploads: 2 });
  } finally { global.fetch = originalFetch; }
});
