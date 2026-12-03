import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { Writable, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import test, { type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { AudioPlayerStatus, VoiceConnection, VoiceConnectionStatus, type AudioPlayer } from '@discordjs/voice';
import { decodeVoiceAudioFrame, GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import { Events, type VoiceBasedChannel } from 'discord.js';
import { createDecoder, createEncoder } from 'libopus-wasm';
import { WebSocketServer, type WebSocket } from 'ws';
import { WasmOpusDecoder } from '../../../src/bots/discord/audio/WasmOpusStreams.js';
import { DiscordBot } from '../../../src/bots/discord/DiscordBot.js';
import { DiscordVoiceManagerService } from '../../../src/bots/discord/services/DiscordVoiceManagerService.js';
import { config } from '../../../src/config/config.js';
import { AuthService, type BotUserSession } from '../../../src/services/AuthService.js';

const owner: BotUserSession = {
  userId: 'gaia-owner', provider: 'discord', providerUserId: 'discord-owner', accessToken: 'linked-token',
  expiresAt: Number.MAX_SAFE_INTEGER,
};
const model = {
  id: 'openai:gpt-live-1.1', provider: 'openai', providerModel: 'gpt-live-1.1', runtime: 'live',
  protocolVersion: 1, websocketRoute: '/live', defaultVoice: 'marin',
  voices: [{ id: 'marin' }, { id: 'halo' }], availability: { configured: true },
  audio: { encoding: 'pcm16le', sampleRate: 24000, channels: 1 },
  appTransports: { supported: ['websocket'] },
};
const logger = { info() {}, warn() {}, error() {}, debug() {} };

interface VoiceTestAccess {
  call?: { connection?: VoiceConnection };
  discordReadyTimeoutMs: number;
  player: AudioPlayer;
  playAudio(pcm: Buffer): void;
  finishPlayback(): void;
  clearPlayback(): void;
  outputs: Set<Readable>;
  inactivityTimer?: ReturnType<typeof setTimeout>;
}

async function fixture(t: TestContext, models = [model], manualDiscordReady = false) {
  const catalogRequests: Array<[string | undefined, string | undefined]> = [];
  const server = createServer((req, res) => {
    catalogRequests.push([req.url, req.headers.authorization]);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ protocolVersions: [1], models }));
  });
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', peer => peer.on('message', (data, binary) => {
    if (!binary && JSON.parse(data.toString()).type === 'voice.session.close') {
      peer.close(1000, 'Session ended');
    }
  }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const origin = 'http://127.0.0.1:' + address.port;
  const previous = { gaiaFrameworkApiBaseUrl: config.gaiaFrameworkApiBaseUrl, discordVoice: config.discordVoice };
  config.gaiaFrameworkApiBaseUrl = origin;
  config.discordVoice = undefined;

  const client = new GaiaFrameworkClient({ endpoint: origin + '/api/v1' });
  const manager = new DiscordVoiceManagerService(logger, new AuthService(logger), client);
  const access = manager as unknown as VoiceTestAccess;
  const discord = Object.assign(new EventEmitter(), { user: { id: 'discord-bot' } });
  let joins = 0;
  const channel = {
    id: 'voice', client: discord, guild: {
      id: 'guild',
      voiceAdapterCreator: () => {
        joins++;
        if (!manualDiscordReady) setImmediate(() => access.call?.connection?.emit(VoiceConnectionStatus.Ready));
        return { sendPayload: () => true, destroy() {} };
      },
    },
  } as unknown as VoiceBasedChannel;

  const ready = (socket: WebSocket, voice = 'halo') => socket.send(JSON.stringify({
    version: 1, type: 'voice.session.ready', sessionId: 'live-session', epoch: 1, generation: 1, sequence: 1,
    conversationId: 'conversation', payload: { voice, model },
  }));

  t.after(async () => {
    manager.leaveVoiceChannel();
    Object.assign(config, previous);
    for (const socket of sockets.clients) socket.terminate();
    await new Promise<void>(resolve => sockets.close(() => resolve()));
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  });
  return { manager, access, channel, discord, sockets, ready, catalogRequests, joins: () => joins };
}

test('Discord discovers Live with the linked token and forwards only the owner’s Opus as 24 kHz Live frames', async t => {
  const f = await fixture(t);
  config.discordVoice = 'halo';
  const connected = once(f.sockets, 'connection');
  const call = f.manager.joinAndPlayAudio(f.channel, 'conversation', owner);
  const [peer, request] = await connected;
  assert.equal(request.url, '/live');
  assert.equal(request.headers.authorization, 'Bearer linked-token');
  const [raw] = await once(peer, 'message');
  const configure = JSON.parse(raw.toString());
  assert.equal(configure.type, 'voice.session.configure');
  assert.equal(configure.payload.modelId, model.id);
  assert.equal(configure.payload.voice, 'halo');
  assert.deepEqual(f.catalogRequests, [['/api/v1/voice/models', 'Bearer linked-token']]);

  f.ready(peer);
  await call;
  const connection = f.access.call!.connection!;
  connection.receiver.speaking.emit('start', 'some-other-linked-user');
  assert.deepEqual([...connection.receiver.subscriptions.keys()], [owner.providerUserId]);

  const frames: Buffer[] = [];
  peer.on('message', (bytes: Buffer, binary: boolean) => {
    if (binary) frames.push(Buffer.from(decodeVoiceAudioFrame(bytes).pcm));
  });
  const opus = await createEncoder({ sampleRate: 48000, channels: 2, frameSize: 960 });
  try {
    const stereo = new Int16Array(960 * 2);
    for (let i = 0; i < stereo.length; i++) stereo[i] = Math.round(12000 * Math.sin(Math.floor(i / 2) / 10));
    for (let i = 0; i < 3; i++) {
      connection.receiver.subscriptions.get(owner.providerUserId)!.push(Buffer.from(opus.encode(stereo)));
    }
  } finally {
    opus.free();
  }
  await t.waitFor(() => assert.ok(frames.some(frame => frame.some(byte => byte !== 0))), { timeout: 2000 });
  assert.ok(frames.every(frame => frame.length === 960));
});

test('a bystander cannot replace or end a call; when the owner moves it closes both sockets', async t => {
  const f = await fixture(t);
  const connected = once(f.sockets, 'connection');
  const call = f.manager.joinAndPlayAudio(f.channel, 'conversation', owner);
  const other = { ...owner, userId: 'gaia-other', providerUserId: 'discord-other' };
  await assert.rejects(f.manager.joinAndPlayAudio(f.channel, 'other', other), /already in a voice call/);
  assert.throws(() => f.manager.leaveOwnedCall(other, 'guild'), /Only the person/);
  assert.throws(() => f.manager.leaveOwnedCall(owner, 'another-guild'), /Only the person/);

  const [peer] = await connected;
  await once(peer, 'message');
  f.ready(peer, 'marin');
  await call;
  const disconnect = once(peer, 'close');
  const connection = f.access.call!.connection!;
  const microphone = connection.receiver.subscriptions.get(owner.providerUserId)!;
  const moved = (id: string) => f.discord.emit(Events.VoiceStateUpdate,
    { channelId: f.channel.id }, { id, channelId: null, guild: { id: 'guild' } });

  moved(other.providerUserId);
  assert.ok(f.access.call);
  moved(owner.providerUserId);
  await disconnect;

  assert.equal(f.access.call, undefined);
  assert.equal(connection.state.status, VoiceConnectionStatus.Destroyed);
  assert.equal(microphone.destroyed, true);
  assert.equal(f.discord.listenerCount(Events.VoiceStateUpdate), 0);
});

test('a delayed bot departure during a rejoin cannot cancel the new Discord call', async t => {
  for (const phase of ['catalog lookup', 'waiting for the Discord join acknowledgement']) {
    await t.test(phase, async scope => {
      const f = await fixture(scope, [model], true);
      const state = (channelId: string | null, sessionId: string) => ({
        id: f.discord.user.id, guild: f.channel.guild, channelId, sessionId,
      });
      const join = f.manager.joinAndPlayAudio(f.channel, 'conversation', owner);
      // The stale event can reject setup before we reach the socket handshake.
      const result = join.catch((error: Error) => error);

      if (phase === 'waiting for the Discord join acknowledgement') {
        await scope.waitFor(() => assert.ok(f.access.call?.connection));
      }
      f.discord.emit(Events.VoiceStateUpdate, state(f.channel.id, 'previous'), state(null, 'previous'));
      assert.ok(f.access.call, 'A departure from the previous call must not cancel admission');

      await scope.waitFor(() => assert.ok(f.access.call?.connection));
      const connected = once(f.sockets, 'connection');
      f.discord.emit(Events.VoiceStateUpdate, state(null, 'previous'), state(f.channel.id, 'current'));
      f.access.call.connection!.emit(VoiceConnectionStatus.Ready);

      const [peer] = await connected;
      await once(peer, 'message');
      f.ready(peer, 'marin');
      assert.equal(await result, undefined);

      const closed = once(peer, 'close');
      if (phase === 'catalog lookup') {
        // Discord takes before from its cache and after from the incoming gateway packet.
        f.discord.emit(Events.VoiceStateUpdate, state(f.channel.id, 'current'), state(null, 'previous'));
        assert.ok(f.access.call, 'An old session must not disconnect the acknowledged call');
        f.discord.emit(Events.VoiceStateUpdate, state(null, 'previous'), state(null, 'current'));
      } else {
        f.discord.emit(Events.VoiceStateUpdate, state(f.channel.id, 'current'), state('other-channel', 'moved'));
      }
      assert.equal(f.access.call, undefined, 'The current bot departure still ends the call');
      await closed;
    });
  }
});

test('the owner leaving during catalog lookup cancels the voice join immediately', async t => {
  const f = await fixture(t);
  const join = f.manager.joinAndPlayAudio(f.channel, 'conversation', owner);
  const member = { id: owner.providerUserId, guild: f.channel.guild, sessionId: 'owner-session' };

  f.discord.emit(Events.VoiceStateUpdate, { ...member, channelId: f.channel.id }, { ...member, channelId: null });

  await assert.rejects(join);
  assert.equal(f.access.call, undefined);
  assert.equal(f.joins(), 0);
  assert.equal(f.sockets.clients.size, 0);
});

test('a transient Discord disconnect can recover, but persistent loss ends the paid session', async t => {
  const f = await fixture(t);
  const connected = once(f.sockets, 'connection');
  const call = f.manager.joinAndPlayAudio(f.channel, 'conversation', owner);
  const [peer] = await connected;
  await once(peer, 'message');
  f.ready(peer, 'marin');
  await call;

  const connection = f.access.call!.connection!;
  f.access.discordReadyTimeoutMs = 40;
  connection.emit(VoiceConnectionStatus.Disconnected);
  connection.emit(VoiceConnectionStatus.Ready);
  await sleep(60);
  assert.ok(f.access.call);

  const closed = once(peer, 'close');
  connection.emit(VoiceConnectionStatus.Disconnected);
  await closed;
  assert.equal(f.access.call, undefined);
  assert.equal(connection.state.status, VoiceConnectionStatus.Destroyed);
});

test('a missing Live model or unknown selected voice fails before joining Discord', async t => {
  for (const [name, models, configuredVoice, expected] of [
    ['missing model', [], undefined, /unavailable on this GAIA backend/],
    ['unknown voice', [model], 'invalid-voice', /DISCORD_VOICE/],
  ] as const) {
    await t.test(name, async scope => {
      const f = await fixture(scope, [...models]);
      config.discordVoice = configuredVoice;
      await assert.rejects(f.manager.joinAndPlayAudio(f.channel, 'conversation', owner), expected);
      assert.equal(f.joins(), 0);
      assert.equal(f.sockets.clients.size, 0);
      assert.equal(f.access.call, undefined);
    });
  }
});

test('leaving during setup cancels the call before Discord or Live connects', async t => {
  const f = await fixture(t);
  const joined = f.manager.joinAndPlayAudio(f.channel, 'conversation', owner);
  f.manager.leaveOwnedCall(owner, 'guild');
  await assert.rejects(joined);
  assert.equal(f.joins(), 0);
  assert.equal(f.sockets.clients.size, 0);
});

test('PCM playback round-trips through Discord Opus; a clear discards pending playback immediately', async t => {
  const f = await fixture(t);
  const decoded: Buffer[] = [];
  let firstPlayback: Promise<void> | undefined;
  f.access.player.play = resource => {
    firstPlayback = pipeline(resource.playStream, new WasmOpusDecoder(1), new Writable({
      write(chunk, _encoding, callback) { decoded.push(Buffer.from(chunk)); callback(); },
    }));
  };

  const input = Buffer.alloc(24000 * 2);
  for (let sample = 0; sample < 24000; sample++) input.writeInt16LE(Math.round(10000 * Math.sin(sample / 10)), sample * 2);
  for (let offset = 0; offset < input.length; offset += 960) f.access.playAudio(input.subarray(offset, offset + 960));
  f.access.finishPlayback();
  assert.ok(firstPlayback);
  await firstPlayback;
  assert.equal(Buffer.concat(decoded).length, 96000);
  assert.ok(decoded.some(chunk => chunk.some(byte => byte !== 0)));

  let stopImmediately = false;
  f.access.player.play = () => {};
  f.access.player.stop = force => { stopImmediately = Boolean(force); return true; };
  f.access.playAudio(input);
  const old = [...f.access.outputs];
  assert.ok(old.length);
  f.access.clearPlayback();
  assert.equal(stopImmediately, true);
  assert.ok(old.every(stream => stream.destroyed));
  assert.equal(f.access.inactivityTimer, undefined);
  await sleep(0);
});

test('a new output burst waits for buffered Discord audio and preserves a short final packet', async t => {
  const f = await fixture(t);
  const player = f.access.player;
  const streams: Readable[] = [];
  // Model a slow Discord player which still holds its first resource when the next reply arrives.
  let status = AudioPlayerStatus.Idle;
  Object.defineProperty(player, 'state', { get: () => ({ status }) });
  player.play = resource => { status = AudioPlayerStatus.Playing; streams.push(resource.playStream); };

  const tone = Buffer.alloc(960 * 20 + 240, 25);
  f.access.playAudio(tone);
  await sleep(1250);
  f.access.playAudio(tone);
  f.access.finishPlayback();
  assert.equal(streams.length, 1, 'A second burst must not replace Discord audio already playing');

  async function decodedLength(stream: Readable) {
    let size = 0;
    await pipeline(stream, new WasmOpusDecoder(1), new Writable({
      write(chunk, _encoding, callback) { size += chunk.length; callback(); },
    }));
    return size;
  }
  assert.equal(await decodedLength(streams[0]), 21 * 1920);
  status = AudioPlayerStatus.Idle;
  player.emit(AudioPlayerStatus.Idle);
  assert.equal(streams.length, 2);
  assert.equal(await decodedLength(streams[1]), 21 * 1920);
});

async function captureDiscordPlayback(t: TestContext, access: VoiceTestAccess) {
  const decoder = await createDecoder({ sampleRate: 48000, channels: 1 });
  const speaking: boolean[] = [];
  const packetPeaks: number[] = [];
  let prepared: Buffer | undefined;

  function setSpeaking(value: boolean) {
    if (value !== (speaking.at(-1) ?? false)) speaking.push(value);
  }

  // Keep the real player clock and audio pipeline; observe what would go out on Discord UDP.
  const connection = {
    state: { status: VoiceConnectionStatus.Ready },
    prepareAudioPacket(packet: Buffer) { prepared = packet; },
    dispatchAudio() {
      if (!prepared) return;

      const samples = decoder.decode(prepared);
      prepared = undefined;
      packetPeaks.push(samples.reduce((peak, value) => Math.max(peak, Math.abs(value)), 0));
      setSpeaking(true);
    },
    setSpeaking,
  };
  VoiceConnection.prototype.subscribe.call(connection as unknown as VoiceConnection, access.player);
  t.after(() => {
    access.clearPlayback();
    decoder.free();
  });

  return { speaking, packetPeaks };
}

function pcm(durationMs: number, amplitude: number) {
  const data = Buffer.alloc(durationMs * 24 * 2);
  for (let sample = 0; sample < data.length / 2; sample++) {
    data.writeInt16LE(Math.round(amplitude * Math.sin(2 * Math.PI * sample / 48)), sample * 2);
  }
  return data;
}

test('Discord signals speaking only during replies while Live continues sending quiet audio', async t => {
  const { access } = await fixture(t);
  const { speaking, packetPeaks } = await captureDiscordPlayback(t, access);
  const quiet = pcm(100, 5);
  access.playAudio(quiet);
  const timer = setInterval(() => access.playAudio(quiet), 100);
  t.after(() => clearInterval(timer));

  await sleep(550);
  assert.equal(packetPeaks.length, 0, 'Idle provider audio must not send even one Discord packet');

  const phrase = pcm(220, 8_000);
  access.playAudio(Buffer.concat([phrase, pcm(80, 0), phrase]));
  await t.waitFor(() => assert.ok(speaking.includes(false)), { timeout: 4000 });
  assert.deepEqual(speaking, [true, false], 'A pause between words must not split the reply');

  const firstWord = packetPeaks.findIndex(peak => peak > 1_000);
  const pause = packetPeaks.findIndex((peak, i) => i > firstWord && peak < 50);
  assert.ok(firstWord >= 0 && pause > firstWord && packetPeaks.slice(pause + 1).some(peak => peak > 1_000),
    'Both words and the silence between them must reach Discord');

  const packetsAfterReply = packetPeaks.length;
  await sleep(350);
  assert.equal(packetPeaks.length, packetsAfterReply, 'Continuing quiet audio must keep the speaker off');

  access.playAudio(pcm(180, 500));
  await t.waitFor(() => assert.ok(speaking.length >= 4), { timeout: 4000 });
  assert.deepEqual(speaking, [true, false, true, false]);
  assert.ok(packetPeaks.slice(packetsAfterReply).some(peak => peak > 100), 'A quieter second reply must still play');
});

test('a gap in Live audio delivery preserves the rest of the same spoken reply', async t => {
  const { access } = await fixture(t);
  const { speaking, packetPeaks } = await captureDiscordPlayback(t, access);

  access.playAudio(pcm(280, 1_000));
  await t.waitFor(() => assert.ok(packetPeaks.filter(peak => peak > 400).length >= 5), { timeout: 4000 });

  // Leave the same provider stream open, with no PCM arriving while Discord drains the first word.
  await sleep(550);
  const beforeSecondWord = packetPeaks.length;
  access.playAudio(pcm(240, 10_000));
  access.finishPlayback();

  await t.waitFor(() => {
    const secondWord = packetPeaks.slice(beforeSecondWord).filter(peak => peak > 5_000);
    assert.ok(secondWord.length >= 8, 'Discord must receive the louder second word');
  }, { timeout: 4000 });
  await t.waitFor(() => assert.equal(speaking.at(-1), false), { timeout: 4000 });
});

test('Discord bot shutdown releases its voice session and platform clients', async t => {
  const f = await fixture(t);
  const connected = once(f.sockets, 'connection');
  const call = f.manager.joinAndPlayAudio(f.channel, 'conversation', owner);
  const [peer] = await connected;
  await once(peer, 'message');
  f.ready(peer, 'marin');
  await call;
  const closed = once(peer, 'close');
  let clientsClosed = 0;
  const bot = Object.assign(Object.create(DiscordBot.prototype), {
    voiceManager: f.manager,
    botDeliveryClient: { disconnect() { clientsClosed++; } },
    client: { async destroy() { clientsClosed++; } },
  }) as DiscordBot;

  await bot.stop();
  await closed;
  assert.equal(f.access.call, undefined);
  assert.equal(clientsClosed, 2);
});
