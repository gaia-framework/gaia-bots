import { AudioPlayerStatus, createAudioPlayer, createAudioResource, EndBehaviorType, entersState, joinVoiceChannel, StreamType, VoiceConnectionStatus, type AudioResource, type VoiceConnection } from '@discordjs/voice';
import { GaiaFrameworkClient } from '@gaia-framework/node-sdk';
import { Events, type TextBasedChannel, type VoiceBasedChannel, type VoiceState } from 'discord.js';
import { inject, injectable } from 'inversify';
import { PassThrough, pipeline, type Readable } from 'node:stream';
import prism from 'prism-media';
import { config } from '../../../config/config.js';
import TYPES from '../../../di/types.js';
import { AuthService, type BotUserSession } from '../../../services/AuthService.js';
import { BACKEND_REQUEST_TIMEOUT_MS } from '../../../services/BackendRequestTimeouts.js';
import type { LoggerService } from '../../../services/interfaces/LoggerService.js';
import { DiscordPlaybackGate } from '../audio/DiscordPlaybackGate.js';
import { WasmOpusDecoder, WasmOpusEncoder } from '../audio/WasmOpusStreams.js';
import { DiscordLiveConnection } from './DiscordLiveConnection.js';

const PLAYBACK_INPUT_TIMEOUT_MS = 1_200;
const DISCORD_PACKET_MS = 20;
const ENCODER_DRAIN_MS = 100;

interface DiscordVoiceCall {
  channel: VoiceBasedChannel;
  owner: BotUserSession;
  stop: AbortController;
  connection?: VoiceConnection;
  live?: DiscordLiveConnection;
  microphone?: Readable;
}

/** Safe to display to the person who invoked a Discord voice command. */
export class DiscordVoiceCallError extends Error {}

@injectable()
export class DiscordVoiceManagerService {
  private call?: DiscordVoiceCall;
  private readonly discordReadyTimeoutMs = 20_000;
  // Let the input timeout close the encoder before Discord gives up on an empty packet queue.
  private readonly player = createAudioPlayer({
    behaviors: { maxMissedFrames: Math.ceil((PLAYBACK_INPUT_TIMEOUT_MS + ENCODER_DRAIN_MS) / DISCORD_PACKET_MS) },
  });
  private readonly outputs = new Set<WasmOpusEncoder>();
  private readonly playbackQueue: AudioResource[] = [];
  private readonly playbackGate = new DiscordPlaybackGate(
    pcm => this.writeAudio(pcm),
    () => this.finishPlayback(),
  );
  private writer?: PassThrough;
  private partialFrameBytes = 0;
  private inactivityTimer?: ReturnType<typeof setTimeout>;

  constructor(
    @inject(TYPES.LoggerService) private readonly logger: LoggerService,
    @inject(TYPES.AuthService) private readonly auth: AuthService,
    @inject(TYPES.GaiaFrameworkClient) private readonly client: GaiaFrameworkClient,
  ) {
    this.player.on(AudioPlayerStatus.Idle, () => {
      const next = this.playbackQueue.shift();
      if (next) this.player.play(next);
    });
    this.player.on('error', () => this.logger.error('[BotVoice] Discord audio playback failed'));
  }

  async joinAndPlayAudio(
    channel: VoiceBasedChannel,
    conversationId: string,
    owner: BotUserSession,
    textChannel?: TextBasedChannel,
  ): Promise<void> {
    if (owner.provider !== 'discord' || !owner.providerUserId || !owner.userId) {
      throw new DiscordVoiceCallError('Link your Discord account to GAIA before starting a voice call.');
    }

    if (this.call) {
      throw new DiscordVoiceCallError(this.isOwner(owner, channel.guild.id)
        ? 'You already have a GAIA voice call. Use !leave before starting another.'
        : 'GAIA is already in a voice call. Its owner can end it with !leave.');
    }

    const call: DiscordVoiceCall = { channel, owner, stop: new AbortController() };
    this.call = call;

    try {
      this.watchChannel(call);
      const model = await this.getLiveModel(call);
      const voice = config.discordVoice ?? model.defaultVoice;
      if (!model.voices.some(candidate => candidate.id === voice)) {
        throw new DiscordVoiceCallError('The configured Discord voice is unavailable for GPT-Live-1.1. Ask the bot operator to check DISCORD_VOICE.');
      }

      call.stop.signal.throwIfAborted();
      const connection = joinVoiceChannel({
        channelId: channel.id,
        guildId: channel.guild.id,
        adapterCreator: channel.guild.voiceAdapterCreator,
        selfDeaf: false,
      });
      call.connection = connection;
      connection.on('error', () => this.logger.error('[BotVoice] Discord voice connection failed'));
      connection.once(VoiceConnectionStatus.Destroyed, () => {
        if (this.call === call) this.endCall();
      });
      connection.on(VoiceConnectionStatus.Disconnected, () => {
        // Discord can restore its gateway connection. Release the billable Live session if it cannot.
        void this.waitForDiscord(call, connection).catch(() => {
          if (this.call !== call) return;
          this.endCall();
          void this.notify(textChannel, 'Discord voice disconnected. Use !join to start another call.');
        });
      });
      connection.subscribe(this.player);

      await this.waitForDiscord(call, connection);
      call.stop.signal.throwIfAborted();
      if (connection.joinConfig.channelId !== channel.id) {
        throw new DiscordVoiceCallError('The bot changed voice channels during setup. Use !join to try again.');
      }

      const url = new URL(model.websocketRoute, config.gaiaFrameworkApiBaseUrl);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      const live = new DiscordLiveConnection({
        url, model, voice, conversationId,
        getToken: async () => (await this.auth.getAccessToken(owner)).access_token,
        invalidateToken: () => this.auth.invalidateAccessToken(owner),
        getSession: (id, signal) => this.auth.withAccessToken(owner, token =>
          this.client.voiceSessions.getSession(id, { token, signal })),
        onAudio: pcm => {
          if (this.call === call) this.playAudio(pcm);
        },
        onClear: () => {
          if (this.call === call) this.clearPlayback();
        },
        onDisconnected: () => {
          if (this.call !== call) return;
          this.endCall();
          void this.notify(textChannel, 'GAIA voice disconnected. Use !join to start another call.');
        },
      });
      call.live = live;
      await live.connect();
      call.stop.signal.throwIfAborted();

      this.listenToOwner(call, connection, live);
      await this.notify(textChannel, 'GAIA voice is ready. Only the person who started this call can speak to GAIA and approve actions.');
    } catch (error) {
      if (this.call === call) this.endCall();
      throw error;
    }
  }

  private waitForDiscord(call: DiscordVoiceCall, connection: VoiceConnection): Promise<VoiceConnection> {
    return entersState(connection, VoiceConnectionStatus.Ready, AbortSignal.any([
      call.stop.signal, AbortSignal.timeout(this.discordReadyTimeoutMs),
    ]));
  }

  private async getLiveModel(call: DiscordVoiceCall) {
    const signal = AbortSignal.any([call.stop.signal, AbortSignal.timeout(BACKEND_REQUEST_TIMEOUT_MS)]);
    const catalog = await this.auth.withAccessToken(call.owner, token =>
      this.client.voiceSessions.getModels({ token, signal }));
    const model = catalog.models.find(entry => entry.id === 'openai:gpt-live-1.1');

    if (!model?.availability.configured || model.runtime !== 'live' || model.protocolVersion !== 1
      || model.websocketRoute !== '/live' || model.audio.encoding !== 'pcm16le'
      || model.audio.sampleRate !== 24000 || model.audio.channels !== 1
      || (model.appTransports && !model.appTransports.supported.includes('websocket'))) {
      throw new DiscordVoiceCallError('GPT-Live-1.1 voice is unavailable on this GAIA backend.');
    }
    return model;
  }

  private watchChannel(call: DiscordVoiceCall): void {
    const { client, guild } = call.channel;
    let botSessionId: string | null = null;
    const onVoiceState = (before: VoiceState, after: VoiceState) => {
      if (this.call !== call || after.guild.id !== guild.id) return;

      const leftChannel = before.channelId === call.channel.id && after.channelId !== call.channel.id;
      if (after.id === call.owner.providerUserId) {
        if (leftChannel) this.endCall();
        return;
      }

      if (after.id !== client.user?.id || !call.connection) return;
      if (after.channelId === call.channel.id) {
        // Discord has acknowledged this bot session in the requested channel.
        botSessionId = after.sessionId;
        return;
      }

      const previousSession = before.channelId === call.channel.id ? before.sessionId : null;
      const departingSession = after.channelId === null ? after.sessionId ?? previousSession : previousSession;
      if (botSessionId && departingSession === botSessionId) this.endCall();
    };
    client.on(Events.VoiceStateUpdate, onVoiceState);
    call.stop.signal.addEventListener('abort', () => client.off(Events.VoiceStateUpdate, onVoiceState), { once: true });
  }

  private listenToOwner(call: DiscordVoiceCall, connection: VoiceConnection, live: DiscordLiveConnection): void {
    // Discord authenticates the speaker's ID. A bystander must never speak as the linked GAIA user.
    const microphone = connection.receiver.subscribe(call.owner.providerUserId, { end: { behavior: EndBehaviorType.Manual } });
    call.microphone = microphone;

    const decoder = new WasmOpusDecoder(1, 24000);
    decoder.on('data', (pcm: Buffer) => {
      if (this.call === call && live.ready) live.sendAudio(pcm);
    });
    pipeline(microphone, decoder, error => {
      if (this.call !== call) return;
      if (error) this.logger.error('[BotVoice] Discord microphone stream failed');
      this.endCall();
    });
  }

  private playAudio(pcm: Buffer): void {
    this.playbackGate.accept(pcm);
    if (!this.writer) return;

    // Some providers stop sending chunks after speech instead of streaming silence.
    clearTimeout(this.inactivityTimer);
    this.inactivityTimer = setTimeout(() => {
      this.playbackGate.reset();
      this.finishPlayback();
    }, PLAYBACK_INPUT_TIMEOUT_MS);
  }

  private writeAudio(pcm: Buffer): void {
    if (!this.writer) {
      this.writer = new PassThrough();
      const ffmpeg = new prism.FFmpeg({
        args: ['-analyzeduration', '0', '-probesize', '32', '-f', 's16le', '-ar', '24000', '-ac', '1', '-i', 'pipe:0',
          '-ar', '48000', '-ac', '1', '-f', 's16le', '-flush_packets', '1'],
      });
      const opus = new WasmOpusEncoder(1);
      this.outputs.add(opus);
      pipeline(this.writer, ffmpeg, opus, error => {
        if (this.outputs.delete(opus) && error && error.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
          this.logger.error('[BotVoice] Discord playback pipeline failed');
        }
      });
      const resource = createAudioResource(opus, { inputType: StreamType.Opus });
      if (this.player.state.status === AudioPlayerStatus.Idle) {
        this.player.play(resource);
      } else {
        this.playbackQueue.push(resource);
      }
    }

    this.writer.write(pcm);
    this.partialFrameBytes = (this.partialFrameBytes + pcm.length) % 960;
  }

  private finishPlayback(): void {
    clearTimeout(this.inactivityTimer);
    this.inactivityTimer = undefined;
    // Complete the final 20 ms Opus packet so its trailing speech reaches Discord.
    this.writer?.end(this.partialFrameBytes ? Buffer.alloc(960 - this.partialFrameBytes) : undefined);
    this.partialFrameBytes = 0;
    this.writer = undefined;
  }

  private clearPlayback(): void {
    this.playbackGate.reset();
    this.finishPlayback();
    for (const resource of this.playbackQueue.splice(0)) resource.playStream.destroy();
    this.player.stop(true);
    for (const stream of this.outputs) stream.destroy();
    this.outputs.clear();
  }

  private async notify(channel: TextBasedChannel | undefined, content: string): Promise<void> {
    if (!channel || !('send' in channel)) return;

    try {
      await channel.send({ content, allowedMentions: { parse: [] } });
    } catch {
      this.logger.warn('[BotVoice] Could not send voice status notification');
    }
  }

  private isOwner(session: BotUserSession, guildId: string): boolean {
    return this.call?.channel.guild.id === guildId && session.provider === 'discord'
      && this.call.owner.userId === session.userId && this.call.owner.providerUserId === session.providerUserId;
  }

  leaveOwnedCall(session: BotUserSession, guildId: string): void {
    if (!this.call) throw new DiscordVoiceCallError('GAIA is not in a voice call.');
    if (!this.isOwner(session, guildId)) throw new DiscordVoiceCallError('Only the person who started this GAIA voice call can end it.');
    this.endCall();
  }

  /** Bot shutdown also releases a call that is still connecting. */
  leaveVoiceChannel(): void {
    this.endCall();
  }

  private endCall(): void {
    const call = this.call;
    this.call = undefined;
    if (!call) return;

    call.stop.abort(new Error('Discord voice call ended'));
    call.live?.close();
    call.microphone?.destroy();
    this.clearPlayback();
    if (call.connection && call.connection.state.status !== VoiceConnectionStatus.Destroyed) call.connection.destroy();
  }
}
