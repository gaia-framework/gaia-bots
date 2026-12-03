import assert from 'node:assert/strict';
import test from 'node:test';
import { DiscordPlaybackGate } from '../../../src/bots/discord/audio/DiscordPlaybackGate.js';

function pcm(milliseconds: number, amplitude: number): Buffer {
  const bytes = Buffer.alloc(milliseconds * 24 * 2);
  for (let offset = 0; offset < bytes.length; offset += 2) {
    bytes.writeInt16LE(offset % 4 ? -amplitude : amplitude, offset);
  }
  return bytes;
}

test('quiet speech, its lead-in and trailing audio reach playback byte for byte', () => {
  const writes: Buffer[] = [];
  let finishes = 0;
  const gate = new DiscordPlaybackGate(bytes => writes.push(bytes), () => { finishes++; });

  gate.accept(pcm(100, 1));
  const lead = pcm(80, 2);
  gate.accept(lead);
  assert.equal(writes.length, 0);

  const quietSpeech = pcm(20, 9);
  const pause = pcm(40, 3);
  const consonant = pcm(20, 0);
  consonant.writeInt16LE(-65, 100);
  const tail = pcm(320, 4);
  for (const part of [quietSpeech, pause, consonant, tail]) gate.accept(part);
  gate.accept(pcm(400, 1));

  assert.deepEqual(Buffer.concat(writes), Buffer.concat([lead, quietSpeech, pause, consonant, tail]));
  assert.equal(finishes, 1);
});

test('one provider chunk can finish a reply and begin the next after an idle interval', () => {
  const bursts: Buffer[][] = [[]];
  const gate = new DiscordPlaybackGate(bytes => bursts.at(-1)!.push(bytes), () => { bursts.push([]); });
  const first = pcm(40, 1000);
  const second = pcm(20, 1600);
  const tail = pcm(320, 2);
  const lead = pcm(80, 3);

  gate.accept(Buffer.concat([first, tail, pcm(200, 1), lead, second]));

  assert.deepEqual(bursts.map(bytes => Buffer.concat(bytes)), [
    Buffer.concat([first, tail]),
    Buffer.concat([lead, second]),
  ]);
});

test('reset discards both an interrupted speech tail and buffered idle audio', () => {
  const writes: Buffer[] = [];
  const gate = new DiscordPlaybackGate(bytes => writes.push(bytes), () => {});
  gate.accept(pcm(20, 100));
  gate.reset();
  writes.length = 0;

  gate.accept(pcm(20, 4));
  assert.equal(writes.length, 0);
  gate.reset();

  const next = pcm(20, 120);
  gate.accept(next);
  assert.deepEqual(Buffer.concat(writes), next);
});
