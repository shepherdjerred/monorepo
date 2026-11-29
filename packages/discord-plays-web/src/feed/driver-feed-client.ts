// Driver feed client: WebSocket in, decoded frames and audio chunks out.
//
// Framework-free on purpose — `FeedCanvas` (or a game's own view) owns the
// canvas and the React state, this owns the socket, the decoder, and the lifetime of every
// `VideoFrame` (a leaked frame stalls the decoder, so exactly one place closes
// them).
//
// Frames are painted the moment the decoder emits them rather than scheduled
// against a clock. That is the whole point of the feed: any presentation buffer
// we added here would give back the latency the transport just saved.

import {
  DRIVER_FEED_AUDIO_FLAG,
  DRIVER_FEED_HEADER_BYTES,
  DRIVER_FEED_KEYFRAME_FLAG,
  DRIVER_FEED_PATH,
  DRIVER_FEED_REPORT_INTERVAL_MS,
  DriverFeedInitSchema,
  type DriverFeedInit,
  type DriverFeedReady,
  type DriverFeedReport,
} from "@shepherdjerred/discord-plays-core/driver-feed/protocol.ts";
import type { FeedAudioFormat } from "./feed-audio.ts";

export type DriverFeedStatus =
  | { readonly kind: "unsupported" }
  | { readonly kind: "connecting" }
  /** Connected and configured, waiting for the next keyframe to start decoding. */
  | { readonly kind: "waiting" }
  | { readonly kind: "playing" }
  | { readonly kind: "error"; readonly message: string };

export type DriverFeedCallbacks = {
  readonly onStatus: (status: DriverFeedStatus) => void;
  /**
   * Paint one decoded frame. The frame is closed as soon as this returns, so
   * draw synchronously and do not retain it. Return true once drawn.
   */
  readonly paint: (frame: VideoFrame) => boolean;
  readonly reportPlayback?: boolean;
  /** The decoder was reset and the picture will blank until the next keyframe. */
  readonly onDecoderReset?: () => void;
  /**
   * One chunk of game audio, interleaved s16le PCM. The view is only valid
   * during the call.
   */
  readonly onAudio?: (pcm: DataView, format: FeedAudioFormat) => void;
};

const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 5000;
/**
 * Decode backlog, in frames, past which the decoder is reset to resync at the
 * next keyframe. H.264 deltas each reference the previous frame, so none can be
 * skipped; a short burst (a TCP stall releasing several frames at once) instead
 * drains through the decoder in milliseconds while only the newest is painted.
 * A reset blanks the picture for up to a keyframe interval (~1 s), so it is
 * reserved for a backlog that is already ~200 ms behind.
 */
const MAX_DECODE_QUEUE_SIZE = 6;
/** Frames still queued behind an output that make painting it pointless. */
const STALE_OUTPUT_QUEUE_SIZE = 2;

export type DriverFeedDecodeState = {
  readonly started: boolean;
  readonly isKeyframe: boolean;
  readonly decodeQueueSize: number;
};

export type DriverFeedDecodeDecision = {
  readonly reset: boolean;
  readonly decode: boolean;
  readonly nextStarted: boolean;
};

/**
 * Whether a decoded frame is worth painting. While a burst drains, frames that
 * already have newer ones queued behind them would be overwritten within a
 * millisecond; skipping them shows the newest picture sooner.
 */
export function shouldPaintDriverFeedOutput(decodeQueueSize: number): boolean {
  return decodeQueueSize < STALE_OUTPUT_QUEUE_SIZE;
}

/** Keep queued decode work bounded; a reset must wait for a fresh entry point. */
export function decideDriverFeedDecode(
  state: DriverFeedDecodeState,
): DriverFeedDecodeDecision {
  // Reject the unit against the current decoder before calling decode(). A
  // decoder at the limit is reset first; only an entry point may be accepted by
  // the freshly configured decoder.
  if (state.decodeQueueSize >= MAX_DECODE_QUEUE_SIZE) {
    return {
      reset: true,
      decode: state.isKeyframe,
      nextStarted: state.isKeyframe,
    };
  }

  const decode = state.isKeyframe || state.started;
  return {
    reset: false,
    decode,
    nextStarted: decode,
  };
}

/** The header byte every binary media message starts with. */
function messageFlags(message: ArrayBuffer): number {
  return new DataView(message, 0, DRIVER_FEED_HEADER_BYTES).getUint8(0);
}

/** Whether a media message's header marks a cold-start decoder entry point. */
function isEntryPointMessage(message: ArrayBuffer): boolean {
  return (messageFlags(message) & DRIVER_FEED_KEYFRAME_FLAG) !== 0;
}

/** Whether a media message carries game audio rather than video. */
export function isDriverFeedAudio(message: ArrayBuffer): boolean {
  return (
    message.byteLength > DRIVER_FEED_HEADER_BYTES &&
    (messageFlags(message) & DRIVER_FEED_AUDIO_FLAG) !== 0
  );
}

/**
 * Retain only the first usable decoder entry point while configuration is
 * asynchronous. A later keyframe must not displace the earliest frame that can
 * start the decoder, and deltas cannot start it at all.
 */
export function retainDriverFeedEntryPoint(
  pending: ArrayBuffer | undefined,
  incoming: ArrayBuffer,
): ArrayBuffer | undefined {
  if (pending !== undefined) return pending;
  if (incoming.byteLength <= DRIVER_FEED_HEADER_BYTES) return undefined;
  return isEntryPointMessage(incoming) ? incoming : undefined;
}

/**
 * Extra query parameters a game's admission policy reads, e.g. Mario Kart's
 * `driverSocketId`. Same-origin cookies travel with the upgrade regardless.
 */
export type DriverFeedQuery = Readonly<Record<string, string>>;

function feedUrl(query: DriverFeedQuery, path: string): string {
  const protocol = globalThis.location.protocol === "https:" ? "wss:" : "ws:";
  const search = new URLSearchParams(query).toString();
  return `${protocol}//${globalThis.location.host}${path}${search === "" ? "" : `?${search}`}`;
}

/**
 * Connect, decode, and paint until the returned disposer is called.
 *
 * Reconnects with backoff: the game page outlives any single game session,
 * so a `/stop` (which drops every client) must not leave a dead canvas behind.
 */
export function connectDriverFeed(
  callbacks: DriverFeedCallbacks,
  query: DriverFeedQuery = {},
  path: string = DRIVER_FEED_PATH,
): () => void {
  if (!("VideoDecoder" in globalThis)) {
    callbacks.onStatus({ kind: "unsupported" });
    return () => {
      // Nothing was started.
    };
  }

  let disposed = false;
  let socket: WebSocket | undefined;
  let decoder: VideoDecoder | undefined;
  let decoderConfig: VideoDecoderConfig | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let attempt = 0;
  let unsupported = false;
  // Monotonic, synthesised locally: the decoder only needs increasing
  // timestamps to order chunks, and a client that missed units during a resync
  // must not rewind its own clock.
  let nextTimestampUs = 0;
  let started = false;
  let pendingEntryPoint: ArrayBuffer | undefined;
  let audioFormat: FeedAudioFormat | undefined;
  const playback: DriverFeedReport | undefined =
    callbacks.reportPlayback === true
      ? { kind: "playback", painted: 0, skipped: 0, resets: 0 }
      : undefined;
  const reportTimer =
    playback === undefined
      ? undefined
      : setInterval(() => {
          if (
            socket?.readyState !== WebSocket.OPEN ||
            decoder?.state !== "configured" ||
            playback.painted + playback.skipped + playback.resets === 0
          )
            return;
          socket.send(JSON.stringify(playback));
          playback.painted = 0;
          playback.skipped = 0;
          playback.resets = 0;
        }, DRIVER_FEED_REPORT_INTERVAL_MS);

  const closeDecoder = () => {
    if (decoder === undefined) return;
    // `close()` throws on an already-closed decoder; state is the documented guard.
    if (decoder.state !== "closed") decoder.close();
    decoder = undefined;
    decoderConfig = undefined;
  };

  const scheduleReconnect = () => {
    if (disposed || unsupported || reconnectTimer !== undefined) return;
    const delay = Math.min(RECONNECT_BASE_MS * 2 ** attempt, RECONNECT_MAX_MS);
    attempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      open();
    }, delay);
  };

  const configure = async (
    init: DriverFeedInit,
    ws: WebSocket,
  ): Promise<void> => {
    closeDecoder();
    started = false;
    audioFormat = {
      sampleRate: init.audioSampleRate,
      channels: init.audioChannels,
    };
    const created = new VideoDecoder({
      output: (frame) => {
        attempt = 0;
        try {
          if (shouldPaintDriverFeedOutput(created.decodeQueueSize)) {
            const painted = callbacks.paint(frame);
            if (playback && painted)
              playback.painted = Math.min(600, playback.painted + 1);
          } else if (playback) {
            playback.skipped = Math.min(600, playback.skipped + 1);
          }
        } finally {
          frame.close();
        }
      },
      error: (error: DOMException) => {
        callbacks.onStatus({ kind: "error", message: error.message });
        // A decoder error is terminal for that decoder; drop the socket so the
        // reconnect path rebuilds both and resyncs at the next keyframe.
        socket?.close();
      },
    });
    const config: VideoDecoderConfig = {
      codec: init.codec,
      codedWidth: init.width,
      codedHeight: init.height,
      // No `description`: per the W3C AVC registration, omitting it selects
      // Annex-B, which is what the server sends.
      optimizeForLatency: true,
    };
    try {
      const support = await VideoDecoder.isConfigSupported(config);
      if (disposed || socket !== ws || ws.readyState !== WebSocket.OPEN) {
        created.close();
        return;
      }
      if (support.supported !== true) {
        unsupported = true;
        created.close();
        callbacks.onStatus({ kind: "unsupported" });
        ws.close();
        return;
      }
      created.configure(config);
    } catch {
      unsupported = true;
      created.close();
      callbacks.onStatus({ kind: "unsupported" });
      ws.close();
      return;
    }
    decoder = created;
    decoderConfig = config;
    callbacks.onStatus({ kind: "waiting" });
    const entryPoint = pendingEntryPoint;
    pendingEntryPoint = undefined;
    if (entryPoint !== undefined) decodeMessage(entryPoint);
    const ready: DriverFeedReady = { kind: "ready" };
    ws.send(JSON.stringify(ready));
  };

  const decodeMessage = (buffer: ArrayBuffer) => {
    if (buffer.byteLength <= DRIVER_FEED_HEADER_BYTES) return;
    const active = decoder;
    const config = decoderConfig;
    if (config === undefined || active?.state !== "configured") {
      pendingEntryPoint = retainDriverFeedEntryPoint(pendingEntryPoint, buffer);
      return;
    }

    const isKeyframe = isEntryPointMessage(buffer);
    const decision = decideDriverFeedDecode({
      started,
      isKeyframe,
      decodeQueueSize: active.decodeQueueSize,
    });
    if (decision.reset) {
      if (playback) playback.resets = Math.min(600, playback.resets + 1);
      active.reset();
      active.configure(config);
      callbacks.onDecoderReset?.();
      callbacks.onStatus({ kind: "waiting" });
    }
    const wasStarted = started;
    started = decision.nextStarted;
    if (!decision.decode) {
      if (playback) playback.skipped = Math.min(600, playback.skipped + 1);
      return;
    }
    if (!wasStarted || decision.reset) {
      callbacks.onStatus({ kind: "playing" });
    }

    active.decode(
      new EncodedVideoChunk({
        type: isKeyframe ? "key" : "delta",
        timestamp: nextTimestampUs,
        data: new Uint8Array(buffer, DRIVER_FEED_HEADER_BYTES),
      }),
    );
    nextTimestampUs += 1;
  };

  function open(): void {
    if (disposed) return;
    pendingEntryPoint = undefined;
    callbacks.onStatus({ kind: "connecting" });
    const ws = new WebSocket(feedUrl(query, path));
    ws.binaryType = "arraybuffer";
    socket = ws;

    ws.addEventListener("message", (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (typeof data === "string") {
        let handshake: unknown;
        try {
          handshake = JSON.parse(data);
        } catch {
          callbacks.onStatus({
            kind: "error",
            message: "driver feed sent malformed handshake data",
          });
          ws.close();
          return;
        }
        const parsed = DriverFeedInitSchema.safeParse(handshake);
        if (!parsed.success) {
          callbacks.onStatus({
            kind: "error",
            message: "driver feed sent an unrecognised handshake",
          });
          ws.close();
          return;
        }
        void configure(parsed.data, ws);
        return;
      }
      if (!(data instanceof ArrayBuffer)) return;
      if (isDriverFeedAudio(data)) {
        if (audioFormat !== undefined) {
          callbacks.onAudio?.(
            new DataView(data, DRIVER_FEED_HEADER_BYTES),
            audioFormat,
          );
        }
        return;
      }
      decodeMessage(data);
    });
    ws.addEventListener("close", () => {
      pendingEntryPoint = undefined;
      closeDecoder();
      scheduleReconnect();
    });
    ws.addEventListener("error", () => {
      // `close` always follows, and it owns the reconnect.
      callbacks.onStatus({
        kind: "error",
        message: "driver feed disconnected",
      });
    });
  }

  open();

  return () => {
    disposed = true;
    if (reportTimer !== undefined) clearInterval(reportTimer);
    if (reconnectTimer !== undefined) clearTimeout(reconnectTimer);
    closeDecoder();
    socket?.close();
    socket = undefined;
  };
}
