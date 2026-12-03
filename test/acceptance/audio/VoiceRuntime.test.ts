import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// Run inside the final Linux image, with /app as the working directory.
async function loadVoiceStreams(): Promise<typeof import('../../../src/bots/discord/audio/WasmOpusStreams.js')> {
  return import(pathToFileURL(resolve('build/bots/discord/audio/WasmOpusStreams.js')).href);
}

test('production FFmpeg resamples mono 24k PCM to stereo 48k PCM', () => {
  assert.match(execFileSync('ffmpeg', ['-version'], { encoding: 'utf8' }), /ffmpeg version/);

  const resampled = execFileSync('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-f', 's16le', '-ar', '24000', '-ac', '1', '-i', 'pipe:0',
    '-f', 's16le', '-ar', '48000', '-ac', '2', 'pipe:1',
  ], {
    input: Buffer.alloc(2400 * 2),
  });

  assert.equal(resampled.length, 4800 * 2 * 2);
});

for (const channels of [1, 2] as const) {
  test(`production WASM Opus round-trips a ${channels}-channel audio frame`, async () => {
    const { WasmOpusEncoder, WasmOpusDecoder } = await loadVoiceStreams();
    const packets: Buffer[] = [];
    const decoded: Buffer[] = [];

    await pipeline(Readable.from([Buffer.alloc(960 * channels * 2)]), new WasmOpusEncoder(channels), new Writable({
      objectMode: true,
      write(packet: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
        packets.push(packet);
        callback();
      },
    }));

    assert.equal(packets.length, 1);

    await pipeline(Readable.from(packets), new WasmOpusDecoder(channels), new Writable({
      write(pcm: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
        decoded.push(pcm);
        callback();
      },
    }));

    assert.equal(Buffer.concat(decoded).length, 960 * channels * 2);
  });
}

test('Discord stereo Opus decodes to 20 ms of 24 kHz mono input per packet for GPT Live', async () => {
  const { WasmOpusEncoder, WasmOpusDecoder } = await loadVoiceStreams();
  const frames = 3;
  const input = Buffer.alloc(frames * 960 * 2 * 2);
  for (let i = 0; i < frames * 960; i++) {
    const sample = Math.round(8000 * Math.sin(2 * Math.PI * 440 * i / 48000));
    input.writeInt16LE(sample, i * 4);
    input.writeInt16LE(sample, i * 4 + 2);
  }

  const decoded: Buffer[] = [];
  await pipeline(Readable.from([input]), new WasmOpusEncoder(2), new WasmOpusDecoder(1, 24000),
    new Writable({
      write(pcm: Buffer, _encoding, next) {
        decoded.push(Buffer.from(pcm));
        next();
      },
    }));

  const pcm = Buffer.concat(decoded);
  assert.equal(pcm.length, frames * 480 * 2);
  assert.ok(pcm.some((_, i) => i % 2 === 0 && Math.abs(pcm.readInt16LE(i)) > 1000));
});

test('production native DAVE library initializes a session', async t => {
  const { DAVESession, DAVE_PROTOCOL_VERSION } = await import('@snazzah/davey');
  const session = new DAVESession(DAVE_PROTOCOL_VERSION, '123456789012345678', '234567890123456789');

  t.after(() => session.reset());

  assert.equal(session.protocolVersion, DAVE_PROTOCOL_VERSION);
});
