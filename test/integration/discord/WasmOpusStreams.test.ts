import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { WasmOpusDecoder, WasmOpusEncoder } from '../../../src/bots/discord/audio/WasmOpusStreams.js';

function tone(frames: number, channels: 1 | 2): Buffer {
  const pcm = Buffer.alloc(frames * 960 * channels * 2);
  for (let sample = 0; sample < frames * 960; sample++) {
    for (let channel = 0; channel < channels; channel++) {
      pcm.writeInt16LE(Math.round(10000 * Math.sin(2 * Math.PI * (440 + channel * 220) * sample / 48000)),
        (sample * channels + channel) * 2);
    }
  }
  return pcm;
}

async function encode(pcm: Buffer, channels: 1 | 2, fragment = pcm.length): Promise<Buffer[]> {
  const chunks: Buffer[] = [];
  for (let i = 0; i < pcm.length; i += fragment) chunks.push(pcm.subarray(i, i + fragment));
  const packets: Buffer[] = [];
  await pipeline(Readable.from(chunks), new WasmOpusEncoder(channels), new Writable({
    objectMode: true,
    write(packet: Buffer, _encoding, callback) { packets.push(packet); callback(); },
  }));
  return packets;
}

async function decode(packets: Buffer[], channels: 1 | 2): Promise<Buffer> {
  const chunks: Buffer[] = [];
  await pipeline(Readable.from(packets), new WasmOpusDecoder(channels), new Writable({
    write(pcm: Buffer, _encoding, callback) { chunks.push(pcm); callback(); },
  }));
  return Buffer.concat(chunks);
}

for (const channels of [1, 2] as const) {
  test(`real WASM ${channels}-channel audio: arbitrary PCM chunks preserve 20ms Opus packets`, async () => {
    const pcm = tone(50, channels);
    const packets = await encode(pcm, channels, 137);
    assert.equal(packets.length, 50);
    assert.ok(packets.every(packet => packet.length > 0 && packet.length < 1276));
    const decoded = await decode(packets, channels);
    assert.equal(decoded.length, pcm.length);
    let energy = 0;
    for (let i = 0; i < decoded.length; i += 2) energy += decoded.readInt16LE(i) ** 2;
    assert.ok(Math.sqrt(energy / (decoded.length / 2)) > 4000, 'decoded signal must be non-silent');
    assert.deepEqual(await encode(pcm, channels, 1), packets);
  });
}

test('encoder retains Prism final partial-frame behavior', async () => {
  assert.equal((await encode(Buffer.alloc(1919), 1)).length, 0);
  assert.equal((await encode(Buffer.alloc(1921), 1)).length, 1);
});

test('construction queues audio until ready, and end plus destroy frees exactly once', async () => {
  let resolve!: (value: { encode(pcm: Buffer): Buffer; free(): void }) => void;
  let freed = 0;
  let encoded = 0;
  const stream = new WasmOpusEncoder(1, () => new Promise(value => { resolve = value; }));
  stream.resume();
  stream.end(Buffer.alloc(1920));
  await new Promise<void>(value => setImmediate(value));
  assert.equal(encoded, 0);
  const closed = once(stream, 'close');
  resolve({ encode: () => { encoded++; return Buffer.from([1]); }, free: () => { freed++; } });
  await closed;
  stream.destroy();
  assert.equal(encoded, 1);
  assert.equal(freed, 1);
});

test('destroy during asynchronous initialization frees the late codec without processing audio', async () => {
  let resolve!: (value: { encode(pcm: Buffer): Buffer; free(): void }) => void;
  let freed = 0;
  const stream = new WasmOpusEncoder(1, () => new Promise(value => { resolve = value; }));
  stream.write(Buffer.alloc(1920));
  await new Promise<void>(value => setImmediate(value));
  const closed = once(stream, 'close');
  stream.destroy();
  resolve({ encode: () => { throw new Error('must not encode'); }, free: () => { freed++; } });
  await closed;
  assert.equal(freed, 1);
});

test('initialization and packet failures reject their pipelines and free resources', async () => {
  const unavailable = new WasmOpusEncoder(1, async () => { throw new Error('initialization failed'); });
  await assert.rejects(pipeline(Readable.from([Buffer.alloc(1920)]), unavailable), /initialization failed/);
  let freed = 0;
  const badPacket = new WasmOpusDecoder(2, 48000, async () => ({
    decode: () => { throw new Error('invalid packet'); }, free: () => { freed++; },
  }));
  await assert.rejects(pipeline(Readable.from([Buffer.from([1])]), badPacket), /invalid packet/);
  assert.equal(freed, 1);
});

test('raw malformed Opus is rejected by the real WASM decoder', async () => {
  await assert.rejects(decode([Buffer.from([3])], 2));
});

test('real codecs survive 200 independent lifecycles with eight concurrent audio streams', async () => {
  for (let batch = 0; batch < 25; batch++) {
    await Promise.all(Array.from({ length: 8 }, async () => {
      const packets = await encode(tone(5, 2), 2, 953);
      assert.equal((await decode(packets, 2)).length, 5 * 960 * 2 * 2);
    }));
  }
});

test('slow downstream keeps packet order with backpressure', async () => {
  const pcm = tone(60, 1);
  const expected = await encode(pcm, 1);
  const actual: Buffer[] = [];
  await pipeline(Readable.from([pcm]), new WasmOpusEncoder(1), new Writable({
    objectMode: true, highWaterMark: 1,
    write(packet: Buffer, _encoding, callback) {
      actual.push(packet);
      setTimeout(callback, 1);
    },
  }));
  assert.deepEqual(actual, expected);
});
