import { Transform, type TransformCallback, type TransformOptions } from 'node:stream';

interface CodecHandle { free(): void }
interface EncoderHandle extends CodecHandle { encode(pcm: Buffer): Uint8Array }
interface DecoderHandle extends CodecHandle { decode(packet: Buffer): Int16Array }

const FRAME_SAMPLES = 960;

abstract class WasmOpusStream<T extends CodecHandle> extends Transform {
  protected codec?: T;

  constructor(options: TransformOptions, private readonly createCodec: () => Promise<T>) {
    super(options);
  }

  override _construct(callback: (error?: Error | null) => void): void {
    // Node holds writes and destruction until asynchronous construction completes.
    this.createCodec().then(codec => {
      this.codec = codec;
      callback();
    }, error => callback(error instanceof Error ? error : new Error('Opus initialization failed')));
  }

  override _flush(callback: TransformCallback): void {
    this.releaseCodec();
    callback();
  }

  override _destroy(error: Error | null, callback: (error: Error | null) => void): void {
    this.releaseCodec();
    callback(error);
  }

  private releaseCodec(): void {
    const codec = this.codec;
    this.codec = undefined;
    codec?.free();
  }
}

export class WasmOpusEncoder extends WasmOpusStream<EncoderHandle> {
  private pending: Buffer = Buffer.alloc(0);
  private readonly frameBytes: number;

  constructor(channels: 1 | 2, createCodec = async (): Promise<EncoderHandle> => {
    const { createEncoder } = await import('libopus-wasm');
    return createEncoder({ sampleRate: 48000, channels, frameSize: FRAME_SAMPLES });
  }) {
    super({ readableObjectMode: true }, createCodec);
    this.frameBytes = FRAME_SAMPLES * channels * 2;
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    try {
      this.pending = Buffer.concat([this.pending, chunk]);
      let offset = 0;
      while (this.pending.length - offset >= this.frameBytes) {
        this.push(Buffer.from(this.codec!.encode(this.pending.subarray(offset, offset + this.frameBytes))));
        offset += this.frameBytes;
      }
      this.pending = Buffer.from(this.pending.subarray(offset));
      callback();
    } catch (error) {
      callback(error instanceof Error ? error : new Error('Opus encoding failed'));
    }
  }

  override _destroy(error: Error | null, callback: (error: Error | null) => void): void {
    // Like Prism, incomplete final PCM frames are discarded, not padded into extra audio.
    this.pending = Buffer.alloc(0);
    super._destroy(error, callback);
  }
}

export class WasmOpusDecoder extends WasmOpusStream<DecoderHandle> {
  constructor(channels: 1 | 2, sampleRate: 24000 | 48000 = 48000, createCodec = async (): Promise<DecoderHandle> => {
    const { createDecoder } = await import('libopus-wasm');
    return createDecoder({ sampleRate, channels });
  }) {
    // Each Discord input chunk is one raw Opus packet, never a byte-stream fragment.
    super({ writableObjectMode: true }, createCodec);
  }

  override _transform(packet: Buffer, _encoding: BufferEncoding, callback: TransformCallback): void {
    try {
      const pcm = this.codec!.decode(packet);
      this.push(Buffer.from(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength)));
      callback();
    } catch (error) {
      callback(error instanceof Error ? error : new Error('Opus decoding failed'));
    }
  }
}
