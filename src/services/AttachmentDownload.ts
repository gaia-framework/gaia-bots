export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_MESSAGE_IMAGES = 4;
export const IMAGE_DOWNLOAD_TIMEOUT_MS = 30_000;

export class AttachmentDownloadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AttachmentDownloadError';
  }
}

export async function downloadImage(
  url: string,
  options: { headers?: HeadersInit; maxBytes?: number; timeoutMs?: number } = {},
): Promise<Buffer> {
  const maxBytes = options.maxBytes ?? MAX_IMAGE_BYTES;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? IMAGE_DOWNLOAD_TIMEOUT_MS);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;

  try {
    const response = await fetch(url, { headers: options.headers, signal: controller.signal });

    if (!response.ok || !response.body) {
      throw new AttachmentDownloadError('The image could not be downloaded.');
    }

    reader = response.body.getReader();
    const declaredSize = Number(response.headers.get('content-length'));

    if (declaredSize > maxBytes) {
      throw new AttachmentDownloadError('Images must be 10 MiB or smaller.');
    }

    const chunks: Buffer[] = [];
    let size = 0;

    while (true) {
      const chunk = await reader.read();

      if (chunk.done) break;

      size += chunk.value.byteLength;

      if (size > maxBytes) {
        throw new AttachmentDownloadError('Images must be 10 MiB or smaller.');
      }

      chunks.push(Buffer.from(chunk.value));
    }

    if (size === 0) {
      throw new AttachmentDownloadError('The downloaded image was empty.');
    }

    return Buffer.concat(chunks, size);
  } catch (error: unknown) {
    if (error instanceof AttachmentDownloadError) throw error;

    throw new AttachmentDownloadError(controller.signal.aborted
      ? 'The image download timed out. Please try again.'
      : 'The image could not be downloaded.');
  } finally {
    clearTimeout(timer);
    controller.abort();
    await reader?.cancel().catch(() => undefined);
    reader?.releaseLock();
  }
}
