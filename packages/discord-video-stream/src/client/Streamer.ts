import { EventEmitter } from "node:events";
import { VoiceConnection } from "./voice/VoiceConnection.js";
import { StreamConnection } from "./voice/StreamConnection.js";
import { GatewayOpCodes } from "./GatewayOpCodes.js";
import type { DiscordUserGatewayClient } from "@shepherdjerred/discord-user-gateway";
import type { GatewayEventMap } from "./GatewayEvents.js";
import type { WebRtcConnWrapper } from "./voice/WebRtcWrapper.js";
import {
  generateStreamKey,
  parseStreamKey,
  type VoiceChannelLike,
} from "../utils.js";
import type { VoiceReceiveObserver } from "./voice/VoiceReceiveObserver.js";

export type VoiceJoinOptions = {
  receiveAudio?: boolean;
  /** Cancel a pending voice handshake without logging out the gateway client. */
  signal?: AbortSignal;

  /**
   * Install the outbound audio RTP packetizer, so this connection can SEND audio without opting
   * into receive. Defaults to false; `receiveAudio` already implies it.
   *
   * This exists as its own option because `receiveAudio` carries three unrelated meanings — the
   * SDP direction ({@link ./voice/BaseMediaConnection.js voiceAudioSdpDirection}), `self_deaf` in
   * the gateway voice state, and whether
   * {@link ./voice/WebRtcWrapper.js WebRtcConnWrapper.setAudioPacketizer} roots the media-handler
   * chain at an `RtcpReceivingSession` — so a caller that wants to talk but not listen cannot get
   * a packetizer by reaching for it without also deafening itself to the channel and renegotiating
   * the SDP as `sendrecv`.
   *
   * Without a packetizer, `sendAudioFrame` drops every frame and returns `false`: an entire track
   * paces out at realtime into nothing while playback reports a clean end.
   */
  sendAudio?: boolean;

  receiveObserver?: VoiceReceiveObserver;
};

export function voiceStateAudioFlags(receiveAudio: boolean): {
  self_mute: false;
  self_deaf: boolean;
} {
  return { self_mute: false, self_deaf: !receiveAudio };
}

export class Streamer {
  private _voiceConnection: VoiceConnection | undefined;
  private _client: DiscordUserGatewayClient;
  private _gatewayEmitter = new EventEmitter<GatewayEventMap>();
  private readonly onGatewayEvent = (packet: {
    readonly t: string;
    readonly d: unknown;
  }): void => {
    this._gatewayEmitter.emit(packet.t, packet.d);
  };

  constructor(client: DiscordUserGatewayClient) {
    this._client = client;

    //listen for messages
    this.client.on("raw", this.onGatewayEvent);
  }

  public get client(): DiscordUserGatewayClient {
    return this._client;
  }

  public get opts() {
    return {};
  }

  public get voiceConnection(): VoiceConnection | undefined {
    return this._voiceConnection;
  }

  public sendOpcode(code: number, data: unknown): void {
    this.client.ws.broadcast({
      op: code,
      d: data,
    });
  }

  public joinVoiceChannel(
    channel: VoiceChannelLike,
    options: VoiceJoinOptions = {},
  ): Promise<WebRtcConnWrapper> {
    let guildId: string | null = null;

    if (
      channel.type === "GUILD_STAGE_VOICE" ||
      channel.type === "GUILD_VOICE"
    ) {
      guildId = channel.guildId;
    }

    return this.joinVoice(guildId, channel.id, options);
  }

  /**
   * Joins a voice channel and returns a WebRtcConnWrapper object.
   * @param guild_id the guild id of the voice channel. If null, it will join a DM voice channel.
   * @param channel_id the channel id of the voice channel
   * @returns the WebRtcConnWrapper object
   * @throws Error if the client is not logged in
   */
  public joinVoice(
    guild_id: string | null,
    channel_id: string,
    options: VoiceJoinOptions = {},
  ): Promise<WebRtcConnWrapper> {
    return new Promise<WebRtcConnWrapper>((resolve, reject) => {
      if (options.signal?.aborted) {
        reject(options.signal.reason);
        return;
      }
      if (!this.client.user) {
        reject("Client not logged in");
        return;
      }
      const user_id = this.client.user.id;
      const abortJoin = () => {
        reject(options.signal?.reason);
        if (this._voiceConnection === voiceConn) this.leaveVoice();
      };
      const voiceConn = new VoiceConnection(
        this,
        guild_id,
        user_id,
        channel_id,
        (conn) => {
          options.signal?.removeEventListener("abort", abortJoin);
          if ((options.receiveAudio ?? false) || (options.sendAudio ?? false)) {
            try {
              conn.setAudioPacketizer();
            } catch (error) {
              // This callback runs inside BaseMediaConnection's
              // setProtocols().then(...) chain, which has no rejection
              // handler. Letting a throw escape would leave this promise
              // pending forever *and* surface as an unhandled rejection, so
              // the caller would hang with no usable error.
              reject(error instanceof Error ? error : new Error(String(error)));

              return;
            }
          }
          resolve(conn);
        },
        options,
      );
      this._voiceConnection = voiceConn;
      options.signal?.addEventListener("abort", abortJoin, { once: true });
      this._gatewayEmitter.on("VOICE_STATE_UPDATE", (d) => {
        if (user_id !== d.user_id) return;
        voiceConn.setSession(d.session_id);
      });
      this._gatewayEmitter.on("VOICE_SERVER_UPDATE", (d) => {
        if (guild_id !== d.guild_id) return;

        // channel_id is not set for guild voice calls
        if (d.channel_id && channel_id !== d.channel_id) return;

        voiceConn.setTokens(d.endpoint, d.token);
      });
      this.signalVideo(false);
    });
  }

  public createStream(): Promise<WebRtcConnWrapper> {
    return new Promise<WebRtcConnWrapper>((resolve, reject) => {
      if (!this.client.user) {
        reject("Client not logged in");
        return;
      }
      if (!this.voiceConnection) {
        reject("cannot start stream without first joining voice channel");
        return;
      }

      this.signalStream();
      const {
        guildId: clientGuildId,
        channelId: clientChannelId,
        session_id,
      } = this.voiceConnection;
      const { id: clientUserId } = this.client.user;

      if (!session_id) throw new Error("Session doesn't exist yet");
      const streamConn = new StreamConnection(
        this,
        clientGuildId,
        clientUserId,
        clientChannelId,
        (conn) => {
          resolve(conn);
        },
      );
      this.voiceConnection.streamConnection = streamConn;
      this._gatewayEmitter.on("STREAM_CREATE", (d) => {
        const { channelId, guildId, userId } = parseStreamKey(d.stream_key);

        if (
          clientGuildId !== guildId ||
          clientChannelId !== channelId ||
          clientUserId !== userId
        )
          return;

        streamConn.serverId = d.rtc_server_id;
        streamConn.streamKey = d.stream_key;
        streamConn.setSession(session_id);
      });
      this._gatewayEmitter.on("STREAM_SERVER_UPDATE", (d) => {
        const { channelId, guildId, userId } = parseStreamKey(d.stream_key);

        if (
          clientGuildId !== guildId ||
          clientChannelId !== channelId ||
          clientUserId !== userId
        )
          return;

        streamConn.setTokens(d.endpoint, d.token);
      });
    });
  }

  public async setStreamPreview(image: Buffer): Promise<void> {
    if (!this.client.token) throw new Error("Please login :)");
    const streamConnection = this.voiceConnection?.streamConnection;
    if (!this.voiceConnection || !streamConnection?.guildId) return;
    const streamKey =
      streamConnection.streamKey ??
      generateStreamKey(
        this.voiceConnection.type,
        streamConnection.guildId,
        streamConnection.channelId,
        streamConnection.botId,
      );
    const data = `data:image/jpeg;base64,${image.toString("base64")}`;
    await this.client.postStreamPreview(streamKey, data);
  }

  public stopStream(): void {
    const stream = this.voiceConnection?.streamConnection;
    if (stream) {
      stream.stop();
      this.signalStopStream();
      if (this.voiceConnection) this.voiceConnection.streamConnection = undefined;
    }
    this._gatewayEmitter.removeAllListeners("STREAM_CREATE");
    this._gatewayEmitter.removeAllListeners("STREAM_SERVER_UPDATE");
  }

  public leaveVoice(): void {
    const voice = this.voiceConnection;
    this.stopStream();
    voice?.stop();

    if (voice) this.signalLeaveVoice();

    this._voiceConnection = undefined;
    this._gatewayEmitter.removeAllListeners("VOICE_STATE_UPDATE");
    this._gatewayEmitter.removeAllListeners("VOICE_SERVER_UPDATE");
  }

  /** Release session listeners while the caller keeps its pooled gateway client. */
  public dispose(): void {
    this.leaveVoice();
    this.client.off("raw", this.onGatewayEvent);
  }

  public signalVideo(video_enabled: boolean): void {
    if (!this.voiceConnection) return;
    const {
      guildId: guild_id,
      channelId: channel_id,
      receiveAudio,
    } = this.voiceConnection;
    this.sendOpcode(GatewayOpCodes.VOICE_STATE_UPDATE, {
      guild_id: guild_id,
      channel_id,
      ...voiceStateAudioFlags(receiveAudio),
      self_video: video_enabled,
    });
  }

  public signalStream(): void {
    if (!this.voiceConnection) return;
    const {
      type,
      guildId: guild_id,
      channelId: channel_id,
      botId: user_id,
    } = this.voiceConnection;

    const streamKey = generateStreamKey(type, guild_id, channel_id, user_id);

    this.sendOpcode(GatewayOpCodes.STREAM_CREATE, {
      type,
      guild_id,
      channel_id,
      preferred_region: null,
    });

    this.sendOpcode(GatewayOpCodes.STREAM_SET_PAUSED, {
      stream_key: streamKey,
      paused: false,
    });
  }

  public signalStopStream(): void {
    if (!this.voiceConnection) return;
    const {
      type,
      guildId: guild_id,
      channelId: channel_id,
      botId: user_id,
    } = this.voiceConnection;

    const streamKey = generateStreamKey(type, guild_id, channel_id, user_id);
    this.sendOpcode(GatewayOpCodes.STREAM_DELETE, {
      stream_key: streamKey,
    });
  }

  public signalLeaveVoice(): void {
    this.sendOpcode(GatewayOpCodes.VOICE_STATE_UPDATE, {
      guild_id: this.voiceConnection?.guildId ?? null,
      channel_id: null,
      self_mute: true,
      self_deaf: false,
      self_video: false,
    });
  }
}
