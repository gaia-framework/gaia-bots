import type { AudioAttachment } from '../../services/AudioTranscriptionService.js';
import { AttachmentDownloadError } from '../../services/AttachmentDownload.js';

const AUDIO_TYPES = new Set([
  'audio/ogg',
  'audio/opus',
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/wav',
  'audio/x-wav',
  'audio/webm',
  'video/mp4',
]);

const AUDIO_FILE_TYPES = new Map([
  ['ogg', 'audio/ogg'],
  ['opus', 'audio/opus'],
  ['mp3', 'audio/mpeg'],
  ['mp4', 'audio/mp4'],
  ['m4a', 'audio/mp4'],
  ['wav', 'audio/wav'],
  ['webm', 'audio/webm'],
]);

export function audioTypeFromFilename(name: string): string | undefined {
  const extension = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();

  return extension ? AUDIO_FILE_TYPES.get(extension) : undefined;
}

export function supportedAudioType(value: string | null | undefined): boolean {
  return AUDIO_TYPES.has(value?.split(';', 1)[0].trim().toLowerCase() ?? '');
}

export function audioPrompt(prompt: string, transcripts: string[]): string {
  return [prompt.trim() || 'Respond to this voice message.', 'Audio transcript:', ...transcripts]
    .filter(Boolean)
    .join('\n\n');
}

export function slackAudioAttachment(file: unknown): AudioAttachment | undefined {
  if (!file || typeof file !== 'object') return undefined;

  const value = file as Record<string, unknown>;

  if (typeof value.mimetype !== 'string') return undefined;
  if (!supportedAudioType(value.mimetype)) {
    if (value.mimetype.startsWith('audio/')) {
      throw new AttachmentDownloadError('Use an OGG/Opus, MP3, MP4, WAV or WebM audio attachment.');
    }

    return undefined;
  }

  if (typeof value.url_private_download !== 'string' || !value.url_private_download) {
    throw new AttachmentDownloadError('Slack did not provide a downloadable audio file.');
  }

  const url = new URL(value.url_private_download);

  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    !(url.hostname === 'files.slack.com' || url.hostname.endsWith('.slack.com'))
  ) {
    throw new AttachmentDownloadError('Slack audio must use a Slack-hosted HTTPS download.');
  }

  return {
    url: url.toString(),
    name: typeof value.name === 'string' ? value.name : 'slack-audio',
    size: typeof value.size === 'number' ? value.size : undefined,
    contentType: value.mimetype,
  };
}
