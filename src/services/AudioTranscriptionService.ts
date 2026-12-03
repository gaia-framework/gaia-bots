import { inject, injectable } from 'inversify';
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import TYPES from '../di/types.js';
import { AuthService, type BotUserSession } from './AuthService.js';

export const MAX_AUDIO_ATTACHMENT_BYTES = 25 * 1024 * 1024;

export interface AudioAttachment {
  url: string;
  name: string;
  size?: number;
  contentType: string | null;
  headers?: HeadersInit;
}

@injectable()
export class AudioTranscriptionService {
  constructor(
    @inject(TYPES.AuthService) private readonly authService: AuthService,
    @inject(TYPES.GaiaFrameworkClient) private readonly client: GaiaFrameworkClient,
  ) {}

  async transcribe(attachment: AudioAttachment, session: BotUserSession): Promise<string> {
    if (
      attachment.size !== undefined &&
      (!Number.isSafeInteger(attachment.size) ||
        attachment.size <= 0 ||
        attachment.size > MAX_AUDIO_ATTACHMENT_BYTES)
    ) {
      throw new Error('Audio attachment is empty or exceeds the upload limit');
    }

    const file = await this.download(attachment);
    const result = await this.authService.withAccessToken(session, async (token) => {
      try {
        return await this.client.speech.recognizeSpeech(undefined, file, {
          token,
          signal: AbortSignal.timeout(120_000),
        });
      } catch (error) {
        // The published SpeechClient still reports HTTP errors as plain Errors.
        // Preserve AuthService's single refresh without retrying provider failures.
        if (
          error instanceof Error &&
          /^Failed to recognize speech: 401(?: |$)/.test(error.message)
        ) {
          throw Object.assign(new Error('GAIA rejected the transcription session'), {
            status: 401,
          });
        }
        throw error;
      }
    });
    if (!result.text?.trim()) throw new Error('Audio transcription is empty');
    return result.text.trim();
  }

  private async download(attachment: AudioAttachment): Promise<File> {
    const response = await fetch(attachment.url, {
      headers: attachment.headers,
      signal: AbortSignal.timeout(30_000),
    });
    const declaredLength = Number(response.headers.get('content-length'));
    if (!response.ok || !response.body || declaredLength > MAX_AUDIO_ATTACHMENT_BYTES) {
      await response.body?.cancel();
      throw new Error('Audio attachment download failed');
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_AUDIO_ATTACHMENT_BYTES)
          throw new Error('Audio attachment exceeds the upload limit');
        chunks.push(new Uint8Array(value));
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    if (!size) throw new Error('Audio attachment is empty');
    return new File(chunks, attachment.name, {
      type: attachment.contentType ?? 'application/octet-stream',
    });
  }
}
