import type { WebRtcConnWrapper } from "../client/voice/WebRtcWrapper.js";
import { normalizeVideoCodec, type SupportedVideoCodec } from "../utils.js";

/**
 * The slice of {@link ../client/Streamer.js Streamer} a lease drives. Structural, so the real
 * streamer satisfies it and tests can stand in for Discord.
 */
export type GoLiveStreamHost = {
  createStream(): Promise<WebRtcConnWrapper>;
  stopStream(): void;
  readonly voiceConnection:
    | { readonly streamConnection?: { readonly closed: boolean } | undefined }
    | undefined;
};

/** What one segment sends: the codec its packetizer needs and the attributes Discord advertises. */
export type GoLiveVideoFormat = {
  readonly codec: SupportedVideoCodec;
  readonly width: number;
  readonly height: number;
  readonly fps: number;
};

/**
 * What the lease did to the Go Live stream for one segment. Every value is a deliberate,
 * observable outcome: a consumer logs and counts them, so a stream that restarts between two
 * items always says why.
 */
export type GoLiveTransition =
  /** No stream was live: opened one. */
  | { readonly kind: "created" }
  /** The live stream was gone (closed by Discord, or replaced): opened a new one. */
  | { readonly kind: "recreated"; readonly reason: "stream-lost" | "codec-change" }
  /** The live stream already carries this format: nothing sent to Discord. */
  | { readonly kind: "reused"; readonly idleMs: number }
  /**
   * The demuxed codec differed from the live packetizer although {@link GoLiveStreamLease.acquire}
   * was told otherwise: re-armed the packetizer on the live stream. RTP timestamps restart.
   */
  | { readonly kind: "rearmed"; readonly reason: "codec-change" }
  /** Same codec, different picture: re-sent the video attributes on the live stream. */
  | {
      readonly kind: "renegotiated";
      readonly idleMs: number;
      readonly from: GoLiveVideoFormat;
      readonly to: GoLiveVideoFormat;
    };

/**
 * Why the owner ended the stream: the slot went idle, the next item plays over another transport,
 * or playback stopped (stop, leave, teardown and voice loss all end there).
 */
export type GoLiveReleaseReason = "idle" | "transport-change" | "stop";

export type GoLiveStreamLeaseOptions = {
  /** Injectable clock (ms), so the idle-gap clock advance is deterministic in tests. */
  readonly now?: () => number;
  readonly onTransition?: (transition: GoLiveTransition) => void;
  readonly onRelease?: (reason: GoLiveReleaseReason) => void;
};

/**
 * Keeps one Go Live stream open across consecutive segments of a slot.
 *
 * Without it every segment — the next item, a subtitle change, a crash or hardware→software retry —
 * ran `createStream()` on start and `stopStream()` on end, so viewers watched the stream end and a
 * new one start between every two videos. A seekable player already kept the stream across seeks;
 * this extends the same property across players. The owner decides when the stream really ends:
 * {@link release} on an idle slot, a transport change, stop, or voice loss.
 *
 * Reuse keeps the RTP packetizers, so timestamps stay continuous; the gap between the previous
 * segment's end and the next one's first frame is added to both media clocks so receivers see a
 * quiet stretch rather than a burst of jitter. A codec change cannot be carried by the existing
 * packetizer and recreates the stream, explicitly. A resolution or frame-rate change re-sends the
 * video attributes on the live stream.
 */
export class GoLiveStreamLease {
  private readonly streamer: GoLiveStreamHost;
  private readonly now: () => number;
  private readonly onTransition: ((transition: GoLiveTransition) => void) | undefined;
  private readonly onRelease: ((reason: GoLiveReleaseReason) => void) | undefined;
  private stream: { readonly closed: boolean } | undefined;
  private conn: WebRtcConnWrapper | undefined;
  private format: GoLiveVideoFormat | undefined;
  /** When the last segment stopped sending, or undefined while one is attached. */
  private idleSinceMs: number | undefined;
  private pendingRecreate: "stream-lost" | "codec-change" | undefined;

  constructor(streamer: GoLiveStreamHost, options: GoLiveStreamLeaseOptions = {}) {
    this.streamer = streamer;
    this.now = options.now ?? (() => performance.now());
    this.onTransition = options.onTransition;
    this.onRelease = options.onRelease;
  }

  /** Whether a stream is currently held open. */
  get active(): boolean {
    return this.conn !== undefined;
  }

  /**
   * The connection the next segment sends on, opening a stream when none is live. `codec` is what
   * the segment's encoder will produce; a held stream whose packetizer sends another codec is
   * recreated rather than re-armed mid-stream.
   */
  async acquire(codec: string | undefined): Promise<WebRtcConnWrapper> {
    const held = this.liveConnection();
    const wanted = codec === undefined ? undefined : normalizeVideoCodec(codec);
    if (held !== undefined) {
      const current = this.format?.codec ?? held.videoCodec;
      if (wanted === undefined || current === undefined || current === wanted) return held;
      this.closeStream();
      this.pendingRecreate = "codec-change";
    }
    this.conn = await this.streamer.createStream();
    this.stream = this.streamer.voiceConnection?.streamConnection;
    this.format = undefined;
    this.idleSinceMs = undefined;
    return this.conn;
  }

  /**
   * Configure the connection for a segment's first attach, doing only what differs from the live
   * stream. Called from {@link ./newApi.js attachPipeline} once the demuxer has reported the video.
   */
  configure(conn: WebRtcConnWrapper, format: GoLiveVideoFormat, videoPlayoutDelayMaxMs?: number): void {
    const previous = this.format;
    const idleMs = this.idleSinceMs === undefined ? 0 : Math.max(0, this.now() - this.idleSinceMs);
    this.idleSinceMs = undefined;
    this.format = format;
    if (previous === undefined || previous.codec !== format.codec) {
      conn.setPacketizer(format.codec, videoPlayoutDelayMaxMs);
      conn.mediaConnection.setSpeaking(true);
      conn.mediaConnection.setVideoAttributes(true, attributes(format));
      const recreated = this.pendingRecreate;
      this.pendingRecreate = undefined;
      this.onTransition?.(
        previous !== undefined
          ? { kind: "rearmed", reason: "codec-change" }
          : recreated === undefined
            ? { kind: "created" }
            : { kind: "recreated", reason: recreated },
      );
      return;
    }
    conn.advanceMediaClocks(idleMs);
    conn.mediaConnection.setSpeaking(true);
    if (sameAttributes(previous, format)) {
      this.onTransition?.({ kind: "reused", idleMs });
      return;
    }
    conn.mediaConnection.setVideoAttributes(true, attributes(format));
    this.onTransition?.({ kind: "renegotiated", idleMs, from: previous, to: format });
  }

  /** A segment stopped sending but the stream stays up: start the idle clock. */
  detach(): void {
    if (this.conn !== undefined) this.idleSinceMs ??= this.now();
  }

  /** End the stream for good. Idempotent; a no-op when nothing is held. */
  release(reason: GoLiveReleaseReason): void {
    if (this.conn === undefined) return;
    this.closeStream();
    this.pendingRecreate = undefined;
    this.onRelease?.(reason);
  }

  /** The held connection, or undefined when Discord closed it or another stream replaced it. */
  private liveConnection(): WebRtcConnWrapper | undefined {
    if (this.conn === undefined) return undefined;
    const current = this.streamer.voiceConnection?.streamConnection;
    if (this.stream !== undefined && current === this.stream && !this.stream.closed) return this.conn;
    // Gone underneath us. Clean up our own closed stream, but never stop one that replaced it.
    if (this.stream !== undefined && current === this.stream) this.streamer.stopStream();
    this.conn = undefined;
    this.stream = undefined;
    this.format = undefined;
    this.idleSinceMs = undefined;
    this.pendingRecreate = "stream-lost";
    return undefined;
  }

  private closeStream(): void {
    this.streamer.stopStream();
    this.conn = undefined;
    this.stream = undefined;
    this.format = undefined;
    this.idleSinceMs = undefined;
  }
}

function attributes(format: GoLiveVideoFormat) {
  return { width: format.width, height: format.height, fps: format.fps };
}

function sameAttributes(a: GoLiveVideoFormat, b: GoLiveVideoFormat): boolean {
  return a.width === b.width && a.height === b.height && a.fps === b.fps;
}
