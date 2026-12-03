import assert from 'node:assert/strict';
import { once } from 'node:events';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { decodeVoiceAudioFrame, type VoiceModel, type VoiceSessionRecovery } from '@gaia-framework/core-sdk';
import { WebSocketServer, type WebSocket } from 'ws';
import { DiscordLiveConnection } from '../../../src/bots/discord/services/DiscordLiveConnection.js';

const model: VoiceModel = {
  id: 'openai:gpt-live-1.1', displayName: 'GPT-Live-1.1', providerModel: 'gpt-live-1.1',
  provider: 'openai', runtime: 'live', protocolVersion: 1, websocketRoute: '/live',
  voices: [{ id: 'halo', displayName: 'Halo' }], defaultVoice: 'halo',
  availability: { configured: true, access: 'unverified' },
  audio: { encoding: 'pcm16le', sampleRate: 24_000, channels: 1 },
  capabilities: { continuousAudio: true, delegatedWork: true, textContext: true,
    assistantRecording: true, fullCallRecording: true },
};
const conversationId = 'discord-conversation';
const sessionId = 'gaia-live-session';
const saved: VoiceSessionRecovery = {
  session: { sessionId, conversationId, epoch: 1, generation: 1,
    modelId: model.id, voice: 'halo', status: 'disconnected', usageComplete: false, recordingStatus: 'off' },
  entries: [], recordings: [], tasks: [],
};
const ready = { model, voice: 'halo', transport: 'websocket' };
const delta = { audio: 'AwA=', audioSequence: 0, sampleRate: 24_000 };

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 3000;
  while (!check()) {
    if (Date.now() >= deadline) assert.fail('Timed out waiting for local voice fixture');
    await delay(5);
  }
}

async function fixture(t: TestContext, overrides: Partial<ConstructorParameters<typeof DiscordLiveConnection>[0]> = {}) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');

  const requests: { route?: string; bearer?: string }[] = [];
  const peers: WebSocket[] = [];
  const controls: { type: string; payload: Record<string, unknown> }[] = [];
  const audio: ReturnType<typeof decodeVoiceAudioFrame>[] = [];
  const playback: Buffer[] = [];
  const errors: string[] = [];
  const recoveries: string[] = [];
  let clears = 0;
  let tokens = 0;
  let invalidated = 0;

  server.on('connection', (peer, req) => {
    peers.push(peer);
    requests.push({ route: req.url, bearer: req.headers.authorization });
    peer.on('error', () => {});
    peer.on('message', (data, binary) => {
      if (binary) audio.push(decodeVoiceAudioFrame(Buffer.from(data as Buffer)));
      else controls.push(JSON.parse(data.toString()));
    });
  });

  const connection = new DiscordLiveConnection({
    url: new URL(`ws://127.0.0.1:${address.port}/live`), model, voice: 'halo', conversationId,
    getToken: () => Promise.resolve(`linked-${++tokens}`),
    invalidateToken: () => { invalidated++; },
    getSession: id => { recoveries.push(id); return Promise.resolve(saved); },
    onAudio: chunk => playback.push(chunk),
    onClear: () => { clears++; },
    onDisconnected: message => errors.push(message),
    ...overrides,
  });

  t.after(async () => {
    connection.close();
    for (const peer of server.clients) peer.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });

  function send(type: string, sequence: number, payload: Record<string, unknown>, epoch = peers.length, id = sessionId) {
    peers.at(-1)!.send(JSON.stringify({ version: 1, type, sequence, conversationId, sessionId: id,
      epoch, generation: epoch, payload }));
  }
  async function start() {
    const connected = connection.connect();
    await until(() => controls.length === 1);
    send('voice.session.ready', 1, ready);
    await connected;
  }

  return { connection, requests, peers, controls, audio, playback, errors, recoveries, send, start,
    get clears() { return clears; }, get invalidated() { return invalidated; } };
}

test('configures linked Live, paces framed owner PCM and silence, clears stale output and ends its session', async t => {
  const f = await fixture(t);
  const connected = f.connection.connect();
  await until(() => f.controls.length === 1);
  assert.deepEqual(f.requests, [{ route: '/live', bearer: 'Bearer linked-1' }]);
  assert.deepEqual(f.controls[0].payload, { conversationId, modelId: model.id, voice: 'halo',
    clientCapabilities: { transports: ['websocket'] } });
  f.connection.sendAudio(Buffer.from([7, 7]));
  assert.equal(f.connection.ready, false);
  assert.equal(f.audio.length, 0);

  f.send('voice.session.ready', 1, ready);
  await connected;
  f.connection.sendAudio(Buffer.alloc(960, 3));
  await until(() => f.audio.length >= 2);
  assert(f.audio[0].pcm.every(value => value === 3));
  assert(f.audio[1].pcm.every(value => value === 0));
  assert.equal(f.audio[0].sequence, 0);
  assert.equal(f.audio[1].sampleOffset, 480);
  assert(f.audio[1].capturedAtMs > f.audio[0].capturedAtMs);

  f.send('voice.audio.delta', 2, delta);
  f.send('voice.playback.clear', 3, {});
  f.send('voice.audio.delta', 4, delta);
  f.send('voice.audio.delta', 5, { ...delta, audioSequence: 1 }, 0);
  await until(() => f.clears > 0);
  assert.deepEqual(f.playback, [Buffer.from([3, 0])]);

  f.connection.close();
  await until(() => f.controls.length === 2);
  assert.equal(f.controls[1].type, 'voice.session.close');
  f.send('voice.session.closed', 6, { state: 'closed' });
  await once(f.peers[0], 'close');
  assert.equal(f.connection.ready, false);
  assert.deepEqual(f.errors, []);
});

test('recovers the same logical session with fresh linked credentials and no replay of pending input or actions', async t => {
  const f = await fixture(t);
  await f.start();
  f.connection.sendAudio(Buffer.from([99, 99]));
  f.peers[0].close(1008, 'Unauthorized: session is no longer active');
  await until(() => f.controls.length === 2);
  f.connection.sendAudio(Buffer.from([13, 13]));
  assert.deepEqual(f.recoveries, [sessionId]);
  assert.equal(f.invalidated, 1);
  assert.equal(f.requests[1].bearer, 'Bearer linked-2');
  assert.deepEqual(f.controls[1], { ...f.controls[0], payload: { ...f.controls[0].payload, recoverSessionId: sessionId } });
  assert.equal(f.connection.ready, false);

  f.send('voice.session.ready', 1, ready);
  await until(() => f.connection.ready);
  const count = f.audio.length;
  await until(() => f.audio.length > count);
  assert(f.audio.at(-1)!.pcm.every(value => value === 0));
  f.send('voice.audio.delta', 2, delta, 1);
  f.send('voice.audio.delta', 2, delta);
  await until(() => f.playback.length === 1);
  assert.deepEqual(f.errors, []);
});

test('fails a replacement that starts a different session and closes on invalid audio', async t => {
  await t.test('different identity', async child => {
    const f = await fixture(child);
    await f.start();
    f.send('voice.session.closed', 2, { state: 'disconnected' });
    await until(() => f.controls.length === 2);
    f.send('voice.session.ready', 1, ready, 2, 'another-session');
    await until(() => f.errors.length > 0);
    assert.equal(f.connection.ready, false);
    assert.match(f.errors[0], /same WebSocket voice call/);
    assert.equal(f.playback.length, 0);
  });
  await t.test('invalid audio', async child => {
    const f = await fixture(child);
    await f.start();
    f.send('voice.audio.delta', 2, { ...delta, audio: 'partial!' });
    await until(() => f.errors.length > 0);
    assert.equal(f.connection.ready, false);
    assert.equal(f.playback.length, 0);
  });
});

test('leaving during token exchange fences delayed authorization and never opens a socket', async t => {
  let authorize!: (token: string) => void;
  const token = new Promise<string>(resolve => { authorize = resolve; });
  const f = await fixture(t, { getToken: () => token });
  const connecting = f.connection.connect();
  f.connection.close();
  await assert.rejects(connecting, /cancelled/);
  authorize('late-token');
  await delay(10);
  assert.equal(f.peers.length, 0);
  assert.equal(f.connection.ready, false);
});

test('refuses to reopen an already ended call or to refresh an unrelated policy rejection', async t => {
  await t.test('durably closed', async child => {
    const f = await fixture(child, { getSession: () => Promise.resolve({
      ...saved, session: { ...saved.session, status: 'closed' },
    }) });
    await f.start();
    f.peers[0].terminate();
    await until(() => f.errors.length === 1);
    assert.equal(f.peers.length, 1);
    assert.equal(f.connection.ready, false);
  });
  await t.test('policy denied', async child => {
    const f = await fixture(child);
    await f.start();
    f.peers[0].close(1008, 'Access denied');
    await until(() => f.errors.length === 1);
    assert.equal(f.invalidated, 0);
    assert.equal(f.recoveries.length, 0);
  });
});
