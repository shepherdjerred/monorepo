import Davey from "@snazzah/davey";
import EventEmitter from "node:events";
import { Log } from "debug-level";
import { randomUUID } from "node:crypto";
import { CodecPayloadType } from "./CodecPayloadType.js";
import { WebRtcConnWrapper } from "./WebRtcWrapper.js";
import { VoiceOpCodes, VoiceOpCodesBinary } from "./VoiceOpCodes.js";
import { STREAMS_SIMULCAST } from "../../utils.js";
import type {
  Message,
  GatewayRequest,
  GatewayResponse,
} from "./VoiceMessageTypes.js";
import type {
  MediaConnectionHost,
  StreamerHost,
  VideoAttributes,
  WebRtcParameters,
} from "./MediaConnectionHost.js";
export type {
  MediaConnectionHost,
  StreamerHost,
  VideoAttributes,
  WebRtcParameters,
} from "./MediaConnectionHost.js";
import type {
  VoiceDaveObservation,
  VoiceReceiveObserver,
  VoiceReceivePacketObservation,
  VoiceReceiveStateObservation,
  VoiceSpeakingObservation,
} from "./VoiceReceiveObserver.js";

// Davey's ambient const enum cannot be referenced by consumers using verbatimModuleSyntax.
const DAVE_MEDIA_TYPE_AUDIO = 0;

type VoiceConnectionStatus = {
  hasSession: boolean;
  hasToken: boolean;
  started: boolean;
  resuming: boolean;
};

type ValueOf<T> = T extends (infer U)[]
  ? U
  : T extends Record<string, infer U>
    ? U
    : never;

/**
 * Payload of the `close` event, emitted when the voice gateway websocket closes and the
 * connection will NOT internally resume (i.e. the connection is dead). `deliberate` marks
 * Discord's 4014 "disconnected" close — sent when the client is removed from the channel
 * (e.g. a moderator disconnect) — as opposed to session loss (4006, network failures, ...).
 */
export type MediaConnectionCloseInfo = {
  source?: "voice" | "go-live";
  code: number;
  reason?: string;
  wasClean?: boolean;
  canResume: boolean;
  deliberate: boolean;
};

type MediaConnectionEvents = {
  select_protocol_ack: [];
  close: [MediaConnectionCloseInfo];
  audio: [ReceivedVoiceAudio];
  audio_error: [Error];
};

export type ReceivedVoiceAudio = {
  userId: string;
  ssrc: number;
  opus: Uint8Array;
};

export type MediaConnectionOptions = {
  receiveAudio?: boolean;
  /**
   * This connection intends to SEND audio even though it is not receiving any. Distinct from
   * `receiveAudio`, which also controls `self_deaf` and the packetizer's chain root.
   */
  sendAudio?: boolean;
  receiveObserver?: VoiceReceiveObserver;
};

/**
 * The direction advertised for the audio m-line.
 *
 * **This string is written from Discord's point of view, not ours.** The SDP built here is
 * installed with `setRemoteDescription(..., "answer")`, so it describes the REMOTE endpoint. A
 * direction naming what we want to do is therefore backwards: to send audio we need Discord to
 * receive it, which is `recvonly`. Saying `sendonly` would declare that Discord sends and we
 * listen, and libdatachannel would refuse to let the local track send at all — the same silence
 * as `inactive`, arrived at from the opposite direction.
 *
 * `inactive` declares a stream neither peer may use, so a connection that intends to emit audio
 * has to say so; installing a packetizer is not enough on its own. `receiveAudio` keeps its
 * historical `sendrecv`, which is symmetric and so reads the same from either side, and a
 * connection asking for neither still says `inactive` — so every existing caller, Go Live among
 * them, negotiates exactly what it always has.
 */
export function voiceAudioSdpDirection(
  receiveAudio: boolean,
  sendAudio = false,
): "sendrecv" | "recvonly" | "inactive" {
  if (receiveAudio) return "sendrecv";
  return sendAudio ? "recvonly" : "inactive";
}

export function prepareReceivedOpus(options: {
  payload: Uint8Array;
  daveProtocolVersion: number;
  daveReady: boolean;
  davePassthrough?: boolean;
  decrypt?: (payload: Uint8Array) => Uint8Array;
}): Uint8Array | null {
  if (options.daveProtocolVersion === 0) {
    if (options.davePassthrough) return options.decrypt?.(options.payload) ?? null;
    return options.payload;
  }
  if (!options.daveReady || options.decrypt === undefined) return null;
  return options.decrypt(options.payload);
}

/** The subset of the WebSocket surface the voice gateway uses — narrow so tests can inject a fake. */
export type VoiceGatewaySocket = Pick<
  WebSocket,
  "binaryType" | "readyState" | "send" | "close" | "addEventListener"
>;

export abstract class BaseMediaConnection
  extends EventEmitter<MediaConnectionEvents>
  implements MediaConnectionHost
{
  private interval: NodeJS.Timeout | null = null;
  public guildId: string | null = null;
  public channelId: string;
  public botId: string;
  public ws: VoiceGatewaySocket | null = null;
  public status: VoiceConnectionStatus;
  public server: string | null = null; //websocket url
  public token: string | null = null;
  public session_id: string | null = null;

  private _webRtcWrapper;
  private _webRtcParams: WebRtcParameters | null = null;
  private _closed = false;
  private _deliberateCloseEmitted = false;
  public ready: (conn: WebRtcConnWrapper) => void;

  private _streamer: StreamerHost;
  private _sequenceNumber = -1;

  private _daveSession: Davey.DaveSession | undefined;
  private _earlyDaveExternalSender: Buffer | undefined;
  private _connectedUsers = new Set<string>();
  private _daveProtocolVersion = 0;
  private _davePendingTransitions = new Map<number, number>();
  private _daveDowngraded = false;
  private readonly _receiveAudio: boolean;
  private readonly _sendAudio: boolean;
  private _receiveObserver: VoiceReceiveObserver | undefined;
  private readonly _audioUsersBySsrc = new Map<number, string>();
  private readonly _speakingSsrcs = new Set<number>();
  private _lastDaveObservation: string | undefined;
  private _receiveReady = false;

  private _logger = new Log("conn");
  private _loggerDave = new Log("conn:dave");
  constructor(
    streamer: StreamerHost,
    guildId: string | null,
    botId: string,
    channelId: string,
    callback: (conn: WebRtcConnWrapper) => void,
    options: MediaConnectionOptions = {},
  ) {
    super();
    this._streamer = streamer;
    this.status = {
      hasSession: false,
      hasToken: false,
      started: false,
      resuming: false,
    };

    this.guildId = guildId;
    this.channelId = channelId;
    this.botId = botId;
    this.ready = callback;
    this._receiveAudio = options.receiveAudio ?? false;
    this._sendAudio = options.sendAudio ?? false;
    this._receiveObserver = options.receiveObserver;
    this._webRtcWrapper = new WebRtcConnWrapper(this);
    this.reportReceiveState();
    this.reportDaveState();
  }

  public abstract get serverId(): string | null;

  public get type(): "guild" | "call" {
    return this.guildId ? "guild" : "call";
  }

  public get webRtcConn() {
    return this._webRtcWrapper;
  }

  public get webRtcParams() {
    return this._webRtcParams;
  }

  public get streamer() {
    return this._streamer;
  }

  public get receiveAudio(): boolean {
    return this._receiveAudio;
  }

  public abstract get daveChannelId(): string;

  /** True once this connection was stopped locally or closed for good by Discord. */
  public get closed(): boolean {
    return this._closed;
  }

  stop(): void {
    this._closed = true;
    this._earlyDaveExternalSender = undefined;
    this.setReceiveReady(false);
    this._webRtcWrapper.close();
    this.ws?.close();
    this._audioUsersBySsrc.clear();
    this._speakingSsrcs.clear();
  }

  /** Replace receive telemetry without renegotiating the active Discord media connection. */
  public setReceiveObserver(observer: VoiceReceiveObserver | undefined): void {
    this._receiveObserver = observer;
    if (observer === undefined) return;
    this.reportReceiveState();
    // DAVE reporting is normally transition-deduplicated. A replacement observer still needs the
    // current state immediately so a channel move cannot leave its fresh gauges at zero.
    this._lastDaveObservation = undefined;
    this.reportDaveState();
    for (const [ssrc, userId] of this._audioUsersBySsrc) {
      this.observeSpeaking({
        state: "mapped",
        userId,
        ssrc,
        speaking: this._speakingSsrcs.has(ssrc),
      });
    }
  }

  private observePacket(observation: VoiceReceivePacketObservation): void {
    this.observe(() => this._receiveObserver?.onPacket?.(observation));
  }

  private observeSpeaking(observation: VoiceSpeakingObservation): void {
    this.observe(() => this._receiveObserver?.onSpeaking?.(observation));
  }

  private observeDave(observation: VoiceDaveObservation): void {
    this.observe(() => this._receiveObserver?.onDaveState?.(observation));
  }

  private observeReceiveState(observation: VoiceReceiveStateObservation): void {
    this.observe(() => this._receiveObserver?.onReceiveState?.(observation));
  }

  private setReceiveReady(ready: boolean): void {
    if (ready === this._receiveReady) return;
    this._receiveReady = ready;
    this.reportReceiveState();
  }

  private reportReceiveState(): void {
    this.observeReceiveState({ ready: this._receiveReady });
  }

  private observe(callback: () => void): void {
    try {
      callback();
    } catch (error) {
      this.emit(
        "audio_error",
        error instanceof Error
          ? error
          : new Error("Voice receive observer failed"),
      );
    }
  }

  private reportDaveState(): void {
    const required = this._daveProtocolVersion > 0;
    const observation = {
      protocolVersion: this._daveProtocolVersion,
      required,
      ready: !required || this.daveReady,
    };
    const key = `${observation.protocolVersion}:${observation.ready}`;
    if (key === this._lastDaveObservation) return;
    this._lastDaveObservation = key;
    this.observeDave(observation);
  }

  /** Seam for tests to inject a fake websocket; production returns a real one. */
  protected createWebSocket(url: string): VoiceGatewaySocket {
    return new WebSocket(url);
  }

  setSession(session_id: string): void {
    this.session_id = session_id;

    this.status.hasSession = true;
    this.start();
  }

  setTokens(server: string, token: string): void {
    this.token = token;
    this.server = server;

    this.status.hasToken = true;
    this.start();
  }

  start(): void {
    if (this._closed) return;
    /*
     ** Connection can only start once both
     ** session description and tokens have been gathered
     */
    if (this.status.hasSession && this.status.hasToken) {
      if (this.status.started) return;
      this.status.started = true;

      this.ws = this.createWebSocket(`wss://${this.server}/?v=8`);
      this.ws.binaryType = "arraybuffer";
      this.ws.addEventListener("open", () => {
        if (this.status.resuming) {
          this.status.resuming = false;
          this.resume();
        } else {
          this.identify();
        }
      });
      this.ws.addEventListener("error", (err) => {
        this._logger.error({ err }, "voice gateway websocket error");
      });
      this.ws.addEventListener("close", (e) => {
        const wasStarted = this.status.started;

        this.interval && clearInterval(this.interval);
        this.status.started = false;
        this.setReceiveReady(false);
        const canResume = e.code === 4_015 || e.code < 4_000;

        // A locally-initiated stop() closes the ws with a resumable-looking code (1000/1005);
        // without this guard that close spawned a phantom resume socket after every normal stop.
        // Discord's 4014 can race behind that local teardown when a moderator disconnect reaches
        // the command gateway first. Surface that deliberate close exactly once so callers can
        // cancel a pending reconnect, while continuing to suppress the local socket close.
        if (this._closed) {
          if (e.code === 4_014 && !this._deliberateCloseEmitted) {
            this._deliberateCloseEmitted = true;
            this.emit("close", {
              code: e.code,
              reason: e.reason,
              wasClean: e.wasClean,
              canResume,
              deliberate: true,
            });
          }
          this._logger.info(
            {
              code: e.code,
              reason: e.reason,
              wasClean: e.wasClean,
              server: this.server,
              daveProtocolVersion: this._daveProtocolVersion,
              daveReady: this.daveReady,
            },
            "voice gateway websocket closed after local stop",
          );
          return;
        }

        const resuming = canResume && wasStarted;
        this._logger.info(
          {
            code: e.code,
            reason: e.reason,
            wasClean: e.wasClean,
            server: this.server,
            daveProtocolVersion: this._daveProtocolVersion,
            daveReady: this.daveReady,
            canResume,
            wasStarted,
            resuming,
          },
          "voice gateway websocket closed",
        );
        if (resuming) {
          this.status.resuming = true;
          this.start();
        } else {
          this._closed = true;
          this._webRtcWrapper?.close();
          this._deliberateCloseEmitted = e.code === 4_014;
          this.emit("close", {
            code: e.code,
            reason: e.reason,
            wasClean: e.wasClean,
            canResume,
            deliberate: e.code === 4_014,
          });
        }
      });
      this.setupEvents();
    }
  }

  handleReady(d: Message.Ready): void {
    // A (re)connected voice session renegotiates SSRCs; mappings from the previous session are
    // stale and repopulate from this session's SPEAKING frames.
    this._audioUsersBySsrc.clear();
    this._speakingSsrcs.clear();
    // we hardcoded the STREAMS_SIMULCAST, which will always be array of 1
    const stream = d.streams[0];
    if (stream === undefined) throw new Error("Voice READY had no stream");
    this._webRtcParams = {
      address: d.ip,
      port: d.port,
      audioSsrc: d.ssrc,
      videoSsrc: stream.ssrc,
      rtxSsrc: stream.rtx_ssrc,
      supportedEncryptionModes: d.modes,
    };
  }

  async handleProtocolAck(d: Message.SelectProtocolAck) {
    if (!("sdp" in d)) throw new Error("Only WebRTC connections are allowed");
    this._daveProtocolVersion = d.dave_protocol_version;
    this._daveDowngraded = this._daveProtocolVersion === 0;
    this.initDave();
    if (this.daveRequired) this._daveSession?.setPassthroughMode(false, 10);
    // Discord's SDP is absolute garbage...Generate one ourselves
    let ip = "",
      port = "",
      iceUsername = "",
      icePassword = "",
      fingerprint = "",
      candidate = "";
    for (const line of d.sdp.split("\n")) {
      if (line.startsWith("c=")) ip = line;
      else if (line.startsWith("a=rtcp")) {
        const rtcpPort = line.split(":")[1];
        if (rtcpPort !== undefined) port = rtcpPort;
      }
      else if (line.startsWith("a=ice-ufrag")) iceUsername = line;
      else if (line.startsWith("a=ice-pwd")) icePassword = line;
      else if (line.startsWith("a=fingerprint")) fingerprint = line;
      else if (line.startsWith("a=candidate")) candidate = line;
    }
    const audioPayloadType = CodecPayloadType.opus.payload_type;
    const audioSection = `
m=audio ${port} UDP/TLS/RTP/SAVPF ${audioPayloadType}
${ip}
a=extmap:1 urn:ietf:params:rtp-hdrext:ssrc-audio-level
a=extmap:3 http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01
a=setup:passive
a=mid:0
a=maxptime:60
a=${voiceAudioSdpDirection(this._receiveAudio, this._sendAudio)}
${iceUsername}
${icePassword}
${fingerprint}
${candidate}
a=rtcp-mux
a=rtpmap:${audioPayloadType} opus/48000/2
a=fmtp:${audioPayloadType} minptime=10;useinbandfec=1;usedtx=1
a=rtcp-fb:${audioPayloadType} transport-cc
a=rtcp-fb:${audioPayloadType} nack
a=ice-lite
`.trim();
    const videoPayloads = Object.values(CodecPayloadType).filter(
      (el) => el.type === "video",
    );
    const videoPayloadTypes = videoPayloads.flatMap((el) => [
      el.payload_type,
      el.rtx_payload_type,
    ]);
    const videoSection = `
m=video ${port} UDP/TLS/RTP/SAVPF ${videoPayloadTypes.join(" ")}
${ip}
a=extmap:2 http://www.webrtc.org/experiments/rtp-hdrext/abs-send-time
a=extmap:3 http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01
a=extmap:14 urn:ietf:params:rtp-hdrext:toffset
a=extmap:13 urn:3gpp:video-orientation
a=extmap:5 http://www.webrtc.org/experiments/rtp-hdrext/playout-delay
a=setup:passive
a=mid:1
a=inactive
${iceUsername}
${icePassword}
${fingerprint}
${candidate}
a=rtcp-mux
a=ice-lite
`.trim();
    const videoRtpMap = videoPayloads
      .flatMap((el) => [
        `a=rtpmap:${el.payload_type} ${el.name}/90000`,
        `a=rtpmap:${el.rtx_payload_type} rtx/90000`,
        `a=fmtp:${el.rtx_payload_type} apt=${el.payload_type}`,
        `a=rtcp-fb:${el.payload_type} ccm fir`,
        `a=rtcp-fb:${el.payload_type} nack`,
        `a=rtcp-fb:${el.payload_type} nack pli`,
        `a=rtcp-fb:${el.payload_type} goog-remb`,
        `a=rtcp-fb:${el.payload_type} transport-cc`,
      ])
      .join("\n");
    this._webRtcWrapper.webRtcConn?.setRemoteDescription(
      [audioSection, videoSection, videoRtpMap].join("\n"),
      "answer",
    );
    this.setReceiveReady(this._receiveAudio);
    this.emit("select_protocol_ack");
  }

  initDave(protocolVersion = this._daveProtocolVersion) {
    this._davePendingTransitions.clear();
    if (protocolVersion) {
      if (this._daveSession) {
        this._daveSession.reinit(
          protocolVersion,
          this.botId,
          this.daveChannelId,
        );
        this._loggerDave.debug(`Reinitialized DAVE`, {
          user_id: this.botId,
          channel_id: this.daveChannelId,
        });
      } else {
        this._daveSession = new Davey.DAVESession(
          protocolVersion,
          this.botId,
          this.daveChannelId,
        );
        this._loggerDave.debug(`Initialized DAVE`, {
          user_id: this.botId,
          channel_id: this.daveChannelId,
        });
      }
      // A gateway may deliver its authenticated external sender before the ACK.
      if (this._earlyDaveExternalSender !== undefined) {
        const externalSender = this._earlyDaveExternalSender;
        this._earlyDaveExternalSender = undefined;
        this.handleDaveExternalSender(externalSender);
      }
      if (this._daveDowngraded) this._daveSession.setPassthroughMode(true);
      this.sendOpcodeBinary(
        VoiceOpCodesBinary.MLS_KEY_PACKAGE,
        this._daveSession.getSerializedKeyPackage(),
      );
    } else if (this._daveSession) {
      this._daveSession.reset();
      this._daveSession.setPassthroughMode(true, 10);
    }
    this.reportDaveState();
  }

  processInvalidCommit(transitionId: number) {
    this._loggerDave.debug("Invalid commit received, reinitializing DAVE", {
      transitionId,
    });
    this.sendOpcode(VoiceOpCodes.MLS_INVALID_COMMIT_WELCOME, {
      transition_id: transitionId,
    });
    this.initDave(this._daveSession?.protocolVersion);
  }

  executePendingTransition(transitionId: number) {
    const newVersion = this._davePendingTransitions.get(transitionId);
    if (newVersion === undefined) {
      this._loggerDave.error("Unrecognized transition ID", { transitionId });
      return;
    }
    // The native prepare call already executes transition zero.
    if (
      transitionId !== 0 &&
      this._daveSession?.executeTransition(transitionId) !== true
    ) {
      this._loggerDave.error("DAVE transition was not executed", { transitionId });
      return;
    }
    const oldVersion = this._daveProtocolVersion;
    this._daveProtocolVersion = newVersion;

    if (oldVersion !== newVersion && newVersion === 0) {
      // Downgraded
      this._daveDowngraded = true;
      this._loggerDave.debug("Downgraded to non-E2E voice call");
    } else if (newVersion > 0) {
      this._daveSession?.setPassthroughMode(false, 10);
      if (this._daveDowngraded) {
        this._daveDowngraded = false;
        this._loggerDave.debug("Upgraded to E2E voice call");
      }
    }

    this._davePendingTransitions.delete(transitionId);
    this._loggerDave.debug(`Pending transition ID ${transitionId} executed`, {
      transitionId,
    });
    this.reportDaveState();
  }

  private prepareDaveTransition(transitionId: number, version: number): void {
    const session = this._daveSession;
    if (session === undefined) {
      // There are no native keys to prepare in an already transport-only session.
      if (version === 0 && this._daveProtocolVersion === 0 && transitionId === 0) return;
      throw new Error("Cannot prepare DAVE transition without a session");
    }
    session.prepareTransition(transitionId, version);
    if (transitionId !== 0 && version === 0) {
      session.setPassthroughMode(true, 120);
    }
    this._davePendingTransitions.set(transitionId, version);
    if (transitionId === 0) {
      this.executePendingTransition(transitionId);
      return;
    }
    this.sendOpcode(VoiceOpCodes.DAVE_TRANSITION_READY, {
      transition_id: transitionId,
    });
  }

  private recognizedDaveUsers(): string[] {
    return [...new Set([this.botId, ...this._connectedUsers])];
  }

  private handleDaveExternalSender(payload: Buffer): void {
    if (payload.length === 0) {
      this._loggerDave.warn("Ignored empty MLS external sender package");
      return;
    }
    const session = this._daveSession;
    if (session === undefined) {
      this._earlyDaveExternalSender = Buffer.from(payload);
      return;
    }
    try {
      if (session.epoch === 0n) {
        // Davey replaces a pending group before parsing the new credential.
        const probe = new Davey.DAVESession(
          session.protocolVersion,
          this.botId,
          this.daveChannelId,
        );
        probe.setExternalSender(payload);
      }
      session.setExternalSender(payload);
      this._loggerDave.debug("Set MLS external sender");
    } catch {
      this._loggerDave.warn("Ignored invalid MLS external sender package");
    }
  }

  private handleDaveProposals(msg: Buffer): void {
    const session = this._daveSession;
    // MLS proposals apply only after the external sender establishes a local group.
    if (session === undefined || session.epoch === null) return;
    try {
      const { commit, welcome } = session.processProposals(
        msg.readUint8(3),
        msg.subarray(4),
        this.recognizedDaveUsers(),
      );
      if (commit) {
        this.sendOpcodeBinary(
          VoiceOpCodesBinary.MLS_COMMIT_WELCOME,
          welcome ? Buffer.concat([commit, welcome]) : commit,
        );
      }
      this._loggerDave.debug("Processed MLS proposal");
    } catch {
      this._loggerDave.warn("Ignored invalid MLS proposals");
    }
  }

  private processDaveGroupUpdate(
    op: VoiceOpCodesBinary.MLS_ANNOUNCE_COMMIT_TRANSITION | VoiceOpCodesBinary.MLS_WELCOME,
    transitionId: number,
    payload: Buffer,
  ): void {
    const session = this._daveSession;
    if (session === undefined) return;
    try {
      if (op === VoiceOpCodesBinary.MLS_WELCOME) {
        session.processWelcome(payload, this.recognizedDaveUsers());
      } else if (!session.processCommit(payload)) {
        return;
      }
      this.prepareDaveTransition(transitionId, session.protocolVersion);
      this._loggerDave.debug("MLS group update processed", { op, transitionId });
    } catch {
      this._loggerDave.debug("MLS group update errored", { op, transitionId });
      this.processInvalidCommit(transitionId);
    }
  }

  setupEvents(): void {
    const socket = this.ws;
    socket?.addEventListener("message", async (e) => {
      if (this._closed || socket !== this.ws) return;
      if (e.data instanceof ArrayBuffer) {
        this.handleBinaryMessages(Buffer.from(e.data));
        return;
      }
      const { op, d, seq } = JSON.parse(e.data as string) as GatewayResponse;
      if (seq) this._sequenceNumber = seq;

      if (op === VoiceOpCodes.READY) {
        // ready
        this.handleReady(d);
        this.setProtocols().then(() => this.ready(this._webRtcWrapper));
        this.setVideoAttributes(false);
      } else if (op >= 4000) {
        console.error(`Error ${this.constructor.name} connection`, d);
      } else if (op === VoiceOpCodes.HELLO) {
        this.setupHeartbeat(d.heartbeat_interval);
      } else if (op === VoiceOpCodes.SELECT_PROTOCOL_ACK) {
        // session description
        this.handleProtocolAck(d);
      } else if (op === VoiceOpCodes.SPEAKING) {
        this.handleSpeakingUpdate(d);
      } else if (op === VoiceOpCodes.HEARTBEAT_ACK) {
        // ignore heartbeat acknowledgements
      } else if (op === VoiceOpCodes.RESUMED) {
        this.status.started = true;
        this.setReceiveReady(true);
      } else if (op === VoiceOpCodes.CLIENTS_CONNECT) {
        d.user_ids.forEach((id) => {
          this._connectedUsers.add(id);
        });
      } else if (op === VoiceOpCodes.CLIENT_DISCONNECT) {
        this._connectedUsers.delete(d.user_id);
        this.handleClientDisconnect(d.user_id);
      } else if (op === VoiceOpCodes.DAVE_PREPARE_TRANSITION) {
        this._loggerDave.debug("Preparing for DAVE transition", d);
        try {
          this.prepareDaveTransition(d.transition_id, d.protocol_version);
        } catch (error) {
          this._loggerDave.error("Failed to prepare DAVE transition", {
            transitionId: d.transition_id,
            error,
          });
        }
      } else if (op === VoiceOpCodes.DAVE_EXECUTE_TRANSITION) {
        this.executePendingTransition(d.transition_id);
      } else if (op === VoiceOpCodes.DAVE_PREPARE_EPOCH) {
        this._loggerDave.debug("Preparing for DAVE epoch", d);
        if (d.epoch === 1) {
          // Only execute selects a new send-side protocol version.
          this.initDave(d.protocol_version);
        }
      } else {
        //console.log("unhandled voice event", {op, d});
      }
    });
  }

  handleBinaryMessages(msg: Buffer) {
    if (msg.length < 3) {
      this._loggerDave.warn("Ignored incomplete voice gateway binary message");
      return;
    }
    this._sequenceNumber = msg.readUint16BE(0);
    const op = msg.readUint8(2);
    this._logger.trace(`Handling binary message with op ${op}`, { op });
    switch (op) {
      case VoiceOpCodesBinary.MLS_EXTERNAL_SENDER: {
        this.handleDaveExternalSender(msg.subarray(3));
        break;
      }
      case VoiceOpCodesBinary.MLS_PROPOSALS: {
        this.handleDaveProposals(msg);
        break;
      }
      case VoiceOpCodesBinary.MLS_ANNOUNCE_COMMIT_TRANSITION:
      case VoiceOpCodesBinary.MLS_WELCOME: {
        if (msg.length < 5) {
          this._loggerDave.warn("Ignored incomplete MLS group update", { op });
          break;
        }
        this.processDaveGroupUpdate(op, msg.readUInt16BE(3), msg.subarray(5));
        break;
      }
    }
    this.reportDaveState();
  }

  public get daveReady(): boolean {
    return this.daveRequired && this._daveSession?.ready === true;
  }

  public get daveRequired(): boolean {
    return this._daveProtocolVersion > 0;
  }

  public get daveSession() {
    return this._daveSession;
  }

  public handleIncomingAudioPacket(packet: Uint8Array): void {
    if (!this._receiveAudio) return;
    let parsed: ReturnType<typeof parseRtpPacket>;
    try {
      parsed = parseRtpPacket(packet);
    } catch (error) {
      this.observePacket({ outcome: "malformed", packetBytes: packet.byteLength });
      this.emit(
        "audio_error",
        error instanceof Error
          ? error
          : new Error("Voice audio receive processing failed"),
      );
      return;
    }

    const userId = this._audioUsersBySsrc.get(parsed.ssrc);
    if (userId === undefined) {
      this.observePacket({
        outcome: "unmapped-ssrc",
        packetBytes: packet.byteLength,
        ssrc: parsed.ssrc,
      });
      return;
    }
    if (userId === this.botId) {
      this.observePacket({
        outcome: "self",
        packetBytes: packet.byteLength,
        ssrc: parsed.ssrc,
        userId,
      });
      return;
    }

    if (this._daveProtocolVersion > 0 && !this.daveReady) {
      this.observePacket({
        outcome: "dave-not-ready",
        packetBytes: packet.byteLength,
        ssrc: parsed.ssrc,
        userId,
      });
      return;
    }

    let opus: Uint8Array;
    try {
      const daveSession = this._daveSession;
      const prepared = prepareReceivedOpus({
        payload: parsed.payload,
        daveProtocolVersion: this._daveProtocolVersion,
        daveReady: this.daveReady,
        // A staged decryptor accepts early encrypted and transport-only frames during upgrades.
        davePassthrough:
          this._daveProtocolVersion === 0 &&
          daveSession?.ready === true &&
          daveSession.canPassthrough(userId),
        ...(daveSession === undefined
          ? {}
          : {
              decrypt: (payload: Uint8Array) =>
                daveSession.decrypt(
                  userId,
                  DAVE_MEDIA_TYPE_AUDIO,
                  Buffer.from(payload),
                ),
            }),
      });
      if (prepared === null) {
        this.observePacket({
          outcome: "dave-not-ready",
          packetBytes: packet.byteLength,
          ssrc: parsed.ssrc,
          userId,
        });
        return;
      }
      opus = prepared;
    } catch (error) {
      this.observePacket({
        outcome: "decrypt-error",
        packetBytes: packet.byteLength,
        ssrc: parsed.ssrc,
        userId,
      });
      this.emit(
        "audio_error",
        error instanceof Error
          ? error
          : new Error("Voice audio decryption failed"),
      );
      return;
    }

    this.emit("audio", { userId, ssrc: parsed.ssrc, opus });
    this.observePacket({
      outcome: "accepted",
      packetBytes: packet.byteLength,
      ssrc: parsed.ssrc,
      userId,
    });
  }

  /** Voice-gateway speaker mapping, public so transports can be tested without a live socket. */
  public handleSpeakingUpdate(update: Message.SpeakingUpdate): void {
    if (!this._receiveAudio) return;
    // A rejoining user speaks with a fresh SSRC and Discord recycles the old one, but not every
    // departure emits CLIENT_DISCONNECT. A stale row would then attribute the recycled SSRC's
    // audio — and the permissions derived from it downstream — to the wrong user.
    for (const [ssrc, mappedUserId] of this._audioUsersBySsrc) {
      if (mappedUserId === update.user_id && ssrc !== update.ssrc) {
        this._audioUsersBySsrc.delete(ssrc);
        this._speakingSsrcs.delete(ssrc);
        this.observeSpeaking({
          state: "disconnected",
          userId: mappedUserId,
          ssrc,
          speaking: false,
        });
      }
    }
    this._audioUsersBySsrc.set(update.ssrc, update.user_id);
    // Tell the transport to route this speaker's incoming RTP to our audio track.
    // Discord only announces speaker SSRCs here (not in the SDP), so an unregistered
    // SSRC is dropped at demux before handleIncomingAudioPacket ever sees it.
    if (this._receiveAudio) {
      this._webRtcWrapper.registerIncomingAudioSsrc(update.ssrc);
    }
    if (update.speaking === 0) {
      this._speakingSsrcs.delete(update.ssrc);
    } else {
      this._speakingSsrcs.add(update.ssrc);
    }
    this.observeSpeaking({
      state: "mapped",
      userId: update.user_id,
      ssrc: update.ssrc,
      speaking: update.speaking !== 0,
    });
  }

  public handleClientDisconnect(userId: string): void {
    for (const [ssrc, mappedUserId] of this._audioUsersBySsrc) {
      if (mappedUserId === userId) {
        this._audioUsersBySsrc.delete(ssrc);
        this._speakingSsrcs.delete(ssrc);
        this.observeSpeaking({
          state: "disconnected",
          userId,
          ssrc,
          speaking: false,
        });
      }
    }
  }

  setupHeartbeat(interval: number): void {
    if (this.interval) {
      clearInterval(this.interval);
    }
    this.interval = setInterval(() => {
      try {
        this.sendOpcode(VoiceOpCodes.HEARTBEAT, {
          t: Date.now(),
          seq_ack: this._sequenceNumber,
        });
      } catch {}
    }, interval);
  }

  sendOpcode<T extends GatewayRequest>(code: T["op"], data: T["d"]): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    this.ws.send(
      JSON.stringify({
        op: code,
        d: data,
      }),
    );
  }
  sendOpcodeBinary(code: VoiceOpCodesBinary, data: Buffer) {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    const buf = Buffer.allocUnsafe(data.length + 1);
    buf.writeUInt8(code);
    data.copy(buf, 1);
    this.ws.send(buf);
  }

  /*
   ** identifies with media server with credentials
   */
  identify(): void {
    if (!this.serverId) throw new Error("Server ID is null or empty");
    if (!this.session_id) throw new Error("Session ID is null or empty");
    if (!this.token) throw new Error("Token is null or empty");
    this.sendOpcode(VoiceOpCodes.IDENTIFY, {
      server_id: this.serverId,
      user_id: this.botId,
      session_id: this.session_id,
      token: this.token,
      video: true,
      streams: STREAMS_SIMULCAST,
      max_dave_protocol_version: Davey.DAVE_PROTOCOL_VERSION ?? 0,
    });
  }

  resume(): void {
    if (!this.serverId) throw new Error("Server ID is null or empty");
    if (!this.session_id) throw new Error("Session ID is null or empty");
    if (!this.token) throw new Error("Token is null or empty");
    this.sendOpcode(VoiceOpCodes.RESUME, {
      server_id: this.serverId,
      session_id: this.session_id,
      token: this.token,
      seq_ack: this._sequenceNumber,
    });
  }

  /*
   ** Sets protocols and ip data used for video and audio.
   ** Uses vp8 for video
   ** Uses opus for audio
   */
  public async setProtocols(): Promise<void> {
    if (!this._webRtcParams) throw new Error("WebRTC parameters not set");
    // if (
    //     this._webRtcParams.supportedEncryptionModes.includes(SupportedEncryptionModes.AES256) &&
    //     !this._streamer.opts.forceChacha20Encryption
    // ) {
    //     encryptionMode = SupportedEncryptionModes.AES256
    // } else {
    //     encryptionMode = SupportedEncryptionModes.XCHACHA20
    // }

    const reconnect = () => {
      const webRtcConn = this._webRtcWrapper.initWebRtc();
      webRtcConn.onStateChange((state) => {
        if (state === "closed" && !this._closed) reconnect();
      });
      webRtcConn.onLocalDescription((sdp) => {
        const rtc_connection_id = randomUUID();
        this.sendOpcode(VoiceOpCodes.SELECT_PROTOCOL, {
          protocol: "webrtc",
          codecs: Object.values(CodecPayloadType) as ValueOf<
            typeof CodecPayloadType
          >[],
          data: sdp,
          sdp: sdp,
          rtc_connection_id,
        });
      });
      webRtcConn.setLocalDescription();
    };
    reconnect();
    return new Promise((resolve) => {
      this.once("select_protocol_ack", () => resolve());
    });
  }

  /*
   * Sets video attributes (width, height, frame rate).
   * enabled -> video on or off
   * attr -> video attributes
   * video and rtx sources are set to ssrc + 1 and ssrc + 2
   */
  public setVideoAttributes(enabled: false): void;
  public setVideoAttributes(enabled: true, attr: VideoAttributes): void;
  public setVideoAttributes(enabled: boolean, attr?: VideoAttributes): void {
    if (!this._webRtcParams) throw new Error("WebRTC parameters not set");
    const { audioSsrc, videoSsrc, rtxSsrc } = this._webRtcParams;
    if (!enabled) {
      this.sendOpcode(VoiceOpCodes.VIDEO, {
        audio_ssrc: audioSsrc,
        video_ssrc: 0,
        rtx_ssrc: 0,
        streams: [],
      });
    } else {
      if (!attr) throw new Error("Need to specify video attributes");
      this.sendOpcode(VoiceOpCodes.VIDEO, {
        audio_ssrc: audioSsrc,
        video_ssrc: videoSsrc,
        rtx_ssrc: rtxSsrc,
        streams: [
          {
            type: "video",
            rid: "100",
            ssrc: videoSsrc,
            active: true,
            quality: 100,
            rtx_ssrc: rtxSsrc,
            // hardcode the max bitrate because we don't really know anyway
            max_bitrate: 10000 * 1000,
            max_framerate: enabled ? attr.fps : 0,
            max_resolution: {
              type: "fixed",
              width: attr.width,
              height: attr.height,
            },
          },
        ],
      });
    }
  }

  /*
   ** Set speaking status
   ** speaking -> speaking status on or off
   */
  public setSpeaking(speaking: boolean): void {
    if (!this._webRtcParams) throw new Error("WebRTC connection not ready");
    this.sendOpcode(VoiceOpCodes.SPEAKING, {
      delay: 0,
      speaking: speaking ? 1 : 0,
      ssrc: this._webRtcParams.audioSsrc,
    });
  }
}

export function parseRtpPacket(packet: Uint8Array): {
  ssrc: number;
  payload: Uint8Array;
} {
  const firstByte = packet[0];
  if (
    packet.byteLength < 12 ||
    firstByte === undefined ||
    (firstByte & 0xc0) !== 0x80
  ) {
    throw new Error("Invalid RTP packet");
  }
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const csrcCount = firstByte & 0x0f;
  let payloadOffset = 12 + csrcCount * 4;
  if (payloadOffset > packet.byteLength) throw new Error("Invalid RTP CSRC list");

  const hasExtension = (firstByte & 0x10) !== 0;
  if (hasExtension) {
    if (payloadOffset + 4 > packet.byteLength) {
      throw new Error("Invalid RTP extension header");
    }
    const extensionWords = view.getUint16(payloadOffset + 2);
    payloadOffset += 4 + extensionWords * 4;
  }
  if (payloadOffset > packet.byteLength) throw new Error("Invalid RTP payload offset");

  let payloadEnd = packet.byteLength;
  const hasPadding = (firstByte & 0x20) !== 0;
  if (hasPadding) {
    const paddingLength = packet[packet.byteLength - 1];
    if (paddingLength === undefined || paddingLength === 0) {
      throw new Error("Invalid RTP padding");
    }
    payloadEnd -= paddingLength;
  }
  if (payloadEnd < payloadOffset) throw new Error("Invalid RTP payload length");

  return {
    ssrc: view.getUint32(8),
    // A view, not a copy: this runs per packet on the receive hot path, and most packets are
    // dropped (unmapped SSRC, own bot) before the payload is ever read. The DAVE path copies the
    // view into decrypt's input Buffer anyway; on the passthrough path the emitted opus therefore
    // aliases the packet buffer, whose only other bytes are the RTP header — a consumer zeroing
    // its opus erases exactly the voice payload, and each packet is a fresh buffer per message.
    payload: packet.subarray(payloadOffset, payloadEnd),
  };
}
