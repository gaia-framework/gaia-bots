// GPT Live sends 24 kHz mono PCM16, including quiet audio between replies.
const BYTES_PER_MS = 24 * 2;
const FRAME_BYTES = 20 * BYTES_PER_MS;
const LEAD_IN_BYTES = 80 * BYTES_PER_MS;
const TAIL_BYTES = 320 * BYTES_PER_MS;

function isQuiet(frame: Buffer): boolean {
  // Same conservative PCM16 floor as GAIA's audible-playback checks.
  let sumSquares = 0;
  for (let offset = 0; offset < frame.length; offset += 2) {
    const sample = frame.readInt16LE(offset);
    if (Math.abs(sample) > 64) return false;
    sumSquares += sample * sample;
  }

  return sumSquares <= (frame.length / 2) * 8 ** 2;
}

/** Keep Discord playback idle during sustained silence, with the original audio around speech. */
export class DiscordPlaybackGate {
  private leadIn: Buffer = Buffer.alloc(0);
  private tailBytes = 0;

  constructor(
    private readonly write: (pcm: Buffer) => void,
    private readonly finish: () => void,
  ) {}

  accept(pcm: Buffer): void {
    for (let offset = 0; offset < pcm.length; offset += FRAME_BYTES) {
      const frame = pcm.subarray(offset, offset + FRAME_BYTES);
      if (!isQuiet(frame)) {
        if (this.leadIn.length) {
          this.write(this.leadIn);
          this.leadIn = Buffer.alloc(0);
        }

        this.write(frame);
        this.tailBytes = TAIL_BYTES;
        continue;
      }

      const keep = Math.min(frame.length, this.tailBytes);
      if (keep) {
        this.write(frame.subarray(0, keep));
        this.tailBytes -= keep;
        if (this.tailBytes === 0) this.finish();
      }

      if (keep < frame.length) {
        const quiet = frame.subarray(keep);
        const discard = Math.max(0, this.leadIn.length + quiet.length - LEAD_IN_BYTES);
        this.leadIn = Buffer.concat([this.leadIn.subarray(discard), quiet]);
      }
    }
  }

  reset(): void {
    this.leadIn = Buffer.alloc(0);
    this.tailBytes = 0;
  }
}
