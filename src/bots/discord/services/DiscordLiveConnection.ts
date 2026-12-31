import {
  LiveVoiceSession, VoiceConnectionRecovery,
  type VoiceModel, type VoiceSessionEvent, type VoiceSessionRecovery,
} from '@gaia-framework/core-sdk';
import WebSocket from 'ws';

interface DiscordLiveOptions {
  url: URL;
  conversationId: string;
  model: VoiceModel;
  voice: string;
  getToken(): Promise<string>;
  invalidateToken(): void;
  getSession(id: string, signal: AbortSignal): Promise<VoiceSessionRecovery>;
  onAudio(pcm: Buffer): void;
  onClear(): void;
  onDisconnected(reason: string): void;
}

const FRAME_MS = 20;
const FRAME_BYTES = 24_000 * 2 * FRAME_MS / 1000;
const MAX_INPUT_BYTES = FRAME_BYTES * 15;

/** One owner's Discord call, including replacement sockets for the same GAIA session. */
export class DiscordLiveConnection {
  private readonly recovery: VoiceConnectionRecovery;
  private socket?: WebSocket;
  private protocol?: LiveVoiceSession;
  private admitted?: { id: string; epoch: number };
  private attempt = 0;
  private stopped = false;
  private initial?: { resolve(): void; reject(reason: Error): void };
  private microphone?: ReturnType<typeof setTimeout>;
  private nextFrameAt = 0;
  private closeDeadline?: ReturnType<typeof setTimeout>;
  private input = Buffer.alloc(0);
  private lastAudioSequence = -1;

  constructor(private readonly options: DiscordLiveOptions) {
    this.recovery = new VoiceConnectionRecovery({
      prepare: (id, signal) => this.prepareRecovery(id, signal),
      connect: id => { void this.open(id); },
      disconnect: () => this.detach(),
      recovering: () => {},
      failed: message => this.finished(message),
    });
  }

  get ready(): boolean {
    return !this.stopped && !!this.microphone && this.protocol?.ready === true;
  }

  connect(): Promise<void> {
    if (this.stopped || this.attempt > 0)
      return Promise.reject(new Error('This Discord voice call has already been used'));

    return new Promise((resolve, reject) => {
      this.initial = { resolve, reject };
      this.recovery.begin();
    });
  }

  sendAudio(pcm: Buffer): void {
    if (!this.ready || !pcm.length) return;

    if (pcm.length + this.input.length > MAX_INPUT_BYTES) {
      this.recovery.fail('Discord microphone audio could not keep up. Rejoin to continue.');
      return;
    }

    this.input = Buffer.concat([this.input, pcm]);
  }

  close(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.recovery.stop();
    this.stopMedia();
    this.initial?.reject(new Error('Voice join was cancelled'));
    this.initial = undefined;

    if (this.protocol?.ready && this.socket?.readyState === WebSocket.OPEN) {
      // Keep the control socket briefly so GAIA can finalize the logical call.
      this.protocol.close();
      this.closeDeadline = setTimeout(() => this.detach(), 3000);
      this.closeDeadline.unref();
    } else {
      this.detach();
    }
  }

  private async prepareRecovery(id: string | undefined, signal: AbortSignal) {
    if (!id) throw Object.assign(new Error('Voice call was never confirmed'), { status: 410 });
    const { session } = await this.options.getSession(id, signal);
    if (session.sessionId !== id || session.conversationId !== this.options.conversationId ||
        session.modelId !== this.options.model.id || session.voice !== this.options.voice || session.status === 'closed')
      throw Object.assign(new Error('Voice call is no longer recoverable'), { status: 410 });

    if (session.leaseExpiresAt && session.leaseExpiresAt > Date.now()) return { retryAfterMs: 500 };
  }

  private async open(recoverSessionId?: string): Promise<void> {
    const attempt = ++this.attempt;
    try {
      const token = await this.options.getToken();
      if (this.stopped || attempt !== this.attempt) return;
      const socket = new WebSocket(this.options.url, {
        headers: { Authorization: `Bearer ${token}` },
        maxPayload: 524_288,
        perMessageDeflate: false,
      });
      this.socket = socket;
      const protocol = new LiveVoiceSession({
        send: frame => socket.send(frame),
        get bufferedAmount() { return socket.bufferedAmount; },
        close: () => socket.close(),
      }, event => this.handleEvent(event, recoverSessionId));
      this.protocol = protocol;

      socket.on('open', () => {
        if (socket !== this.socket || this.stopped) return;
        protocol.configure({
          conversationId: this.options.conversationId,
          modelId: this.options.model.id,
          voice: this.options.voice,
          recoverSessionId,
          clientCapabilities: { transports: ['websocket'] },
        });
      });
      socket.on('message', (data, binary) => {
        if (socket !== this.socket) return;
        try {
          if (binary) throw new Error('Unexpected binary output');
          protocol.accept(data.toString());
        } catch {
          if (this.stopped) this.detach();
          else this.recovery.fail('GAIA returned an invalid Live voice event.');
        }
      });
      // ws follows transport errors with a close event. Handle both through a single recovery path.
      socket.on('error', () => {});
      socket.on('close', (code, reason) => {
        if (socket === this.socket) this.socketClosed(code, reason.toString());
      });
    } catch {
      if (!this.stopped && attempt === this.attempt)
        this.recovery.fail('Could not open the linked GAIA voice session.');
    }
  }

  private socketClosed(code: number, reason: string): void {
    if (this.stopped) {
      this.detach();
      return;
    }
    if (code === 1008) {
      if (this.admitted && ['Unauthorized: session is no longer active', 'Unauthorized: socket credential expired'].includes(reason)) {
        this.options.invalidateToken();
      } else {
        this.recovery.fail('GAIA rejected the voice connection. Check the linked account and Live access.');
        return;
      }
    }
    if (this.admitted) this.recovery.lost();
    else this.recovery.fail('GAIA disconnected before the Live voice session was ready.');
  }

  private handleEvent(event: VoiceSessionEvent, recoverSessionId?: string): void {
    const { type, payload } = event;
    if (this.stopped) {
      if (type === 'voice.session.closed') this.detach();
      return;
    }
    switch (type) {
      case 'voice.session.ready':
        this.admitSession(event, recoverSessionId);
        break;
      case 'voice.session.media':
        this.recovery.fail('GAIA requires WebRTC. Enable WebSocket voice transport for Discord.');
        break;
      case 'voice.audio.delta':
        if (this.ready) this.receiveAudio(payload);
        break;
      case 'voice.playback.clear':
        this.options.onClear();
        break;
      case 'voice.session.state':
        if (payload.state === 'closing') this.stopMedia();
        break;
      case 'voice.session.closed':
        if (payload.state === 'disconnected' && this.admitted) this.recovery.lost();
        else this.recovery.fail('GAIA ended the voice call.');
        break;
      case 'voice.error':
        this.handleVoiceError(payload, recoverSessionId);
        break;
    }
  }

  private handleVoiceError(payload: Record<string, unknown>, recoverSessionId?: string): void {
    if (payload.fatal !== true) return;
    if (payload.code === 'voice_session_owned' && recoverSessionId) this.recovery.lost();
    else this.recovery.fail('GAIA could not continue the Live voice call.');
  }

  private admitSession(event: VoiceSessionEvent, recoverSessionId?: string): void {
    const { payload } = event;
    if ((recoverSessionId && (event.sessionId !== recoverSessionId || event.epoch <= (this.admitted?.epoch ?? 0))) ||
        (payload.transport && payload.transport !== 'websocket')) {
      this.recovery.fail('GAIA could not recover the same WebSocket voice call.');
      return;
    }
    this.admitted = { id: event.sessionId, epoch: event.epoch };
    this.recovery.ready(event.sessionId);
    this.nextFrameAt = performance.now() + FRAME_MS;
    this.scheduleMicrophone();
    this.initial?.resolve();
    this.initial = undefined;
  }

  private receiveAudio(payload: Record<string, unknown>): void {
    const sequence = payload.audioSequence;
    if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 0 ||
        payload.sampleRate !== 24_000 || typeof payload.audio !== 'string')
      throw new Error('Invalid Live audio metadata');
    if (sequence <= this.lastAudioSequence) return;

    const pcm = Buffer.from(payload.audio, 'base64');
    if (!pcm.length || pcm.length % 2 || pcm.toString('base64') !== payload.audio)
      throw new Error('Invalid Live PCM');
    this.lastAudioSequence = sequence;
    this.options.onAudio(pcm);
  }

  private scheduleMicrophone(): void {
    const delay = Math.max(1, Math.ceil(this.nextFrameAt - performance.now()));
    this.microphone = setTimeout(() => this.pumpMicrophone(), delay);
    this.microphone.unref();
  }

  private pumpMicrophone(): void {
    if (!this.ready) return;
    // Keep Discord's silence on the GAIA timeline. Absolute deadlines avoid a growing
    // backlog on long calls. After a scheduler stall, send at most two frames per tick.
    const now = performance.now();
    this.nextFrameAt = Math.max(this.nextFrameAt, now - FRAME_MS);
    try {
      while (this.nextFrameAt <= now) {
        const frame = Buffer.alloc(FRAME_BYTES);
        const bytes = Math.min(this.input.length - this.input.length % 2, FRAME_BYTES);
        this.input.copy(frame, 0, 0, bytes);
        this.input = this.input.subarray(bytes);
        this.protocol?.audio(frame, this.nextFrameAt);
        this.nextFrameAt += FRAME_MS;
      }
      this.scheduleMicrophone();
    } catch {
      this.recovery.lost();
    }
  }

  private stopMedia(): void {
    clearTimeout(this.microphone);
    this.microphone = undefined;
    this.input = Buffer.alloc(0);
    this.options.onClear();
  }

  private detach(): void {
    ++this.attempt;
    clearTimeout(this.closeDeadline);
    this.stopMedia();
    this.lastAudioSequence = -1;
    this.protocol?.transportClosed();
    this.protocol = undefined;
    const socket = this.socket;
    this.socket = undefined;
    if (socket?.readyState === WebSocket.OPEN) socket.close();
    else if (socket?.readyState === WebSocket.CONNECTING) socket.terminate();
  }

  private finished(message: string): void {
    this.stopped = true;
    if (this.initial) {
      this.initial.reject(new Error(message));
      this.initial = undefined;
    } else {
      this.options.onDisconnected(message);
    }
  }
}
