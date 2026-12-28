import type { DiscordUserGatewayClient } from "@shepherdjerred/discord-user-gateway";
import type { Readable } from "node:stream";
import {
  prepareStream,
  Encoders,
  computeLetterbox,
  type PlayStreamOptions,
  type StreamObserver,
} from "@shepherdjerred/discord-video-stream";
import type { EncoderHandles } from "@shepherdjerred/discord-stream-lifecycle/types";
import { GameStreamerBase } from "@shepherdjerred/discord-plays-core/stream/game-streamer-base.ts";
import { DISPLAY_ASPECT } from "#src/emulator/constants.ts";
import { frameBytes, type FrameFormat } from "#src/engine/format.ts";
import { createAudioTransport } from "#src/stream/audio-transport.ts";
import { LatestFrameSink } from "@shepherdjerred/discord-plays-core/stream/latest-frame-sink.ts";
import {
  streamFrameIntervalMs,
  streamFramesDroppedTotal,
  streamFrameWriteMs,
} from "#src/observability/metrics.ts";
import {
  createStreamObserver,
  newSessionStats,
  createLatencyObservations,
  type SessionStats,
} from "#src/stream/stream-observer.ts";
import { createStreamMetrics, type StreamMetrics } from "./session-metrics.ts";
import {
  StreamLatencyTracker,
  type VideoSourceTiming,
} from "#src/stream/stream-latency-tracker.ts";
import { logger } from "#src/logger.ts";

export type GameStreamerOptions = {
  /**
   * Pre-built, already-logged-in `@shepherdjerred/discord-user-gateway` client
   * (typically supplied by the userbot pool). The streamer drives voice/video
   * through this client and does not own its lifecycle — callers manage
   * login/destroy.
   */
  selfbotClient: DiscordUserGatewayClient;
  guildId: string;
  channelId: string;
  /** Static game key when this streamer is reused by another runtime. */
  runtime?: string;
  /** The engine's frames and audio; sizes the raw inputs handed to ffmpeg. */
  format: FrameFormat;
  pixelFormat?: "bgra" | "rgba";
  displayAspect?: number;
  onMediaOverrun?: (kind: "audio") => void;
  // Height of the 16:9 output canvas; the 4:3 game is pillarboxed onto it.
  canvasHeight: number;
  frameRate: number;
  bitrateKbps: number;
  bitrateMaxKbps: number;
  // VAAPI hardware H.264 encoding on an Intel iGPU; falls back to libx264 when off.
  hardwareAcceleration: boolean;
  vaapiDevice: string;
  // `-async_depth` for the VAAPI encoder (1 = lowest latency; ffmpeg default 2).
  encoderAsyncDepth: number;
  // Fork realtime opt-ins: per-packet muxer flush + low-delay Opus.
  lowLatencyMux: boolean;
  lowDelayAudio: boolean;
  // Jitter-buffer ceiling advertised to viewers (playout-delay RTP extension).
  videoPlayoutDelayMaxMs: number;
  onEncoderStarted: () => void;
  recordMux?: (output: Readable) => Readable;
  onSessionEnded?: () => void | Promise<void>;
};

export async function notifyStreamSessionEnded(
  hadSession: boolean,
  onSessionEnded?: () => void | Promise<void>,
): Promise<void> {
  if (hadSession && onSessionEnded !== undefined) {
    await onSessionEnded();
  }
}

export const MAX_BUFFERED_FRAMES = 3;

export type StreamFrameTiming = {
  contentTimeMs: number;
  inputReceivedAtMs?: number;
};

// Streams the emulator's BGRA frames into a Discord voice channel as a Go-Live
// broadcast. The lifecycle (join voice → encode → broadcast → leave) is owned by
// the shared GameStreamerBase; this subclass supplies Mario Kart-specific side
// effects (BGRA input, s16le audio, the bounded frame queue) and preserves the
// richer ffmpeg/session metrics.
export class GameStreamer extends GameStreamerBase {
  private readonly options: GameStreamerOptions;
  private readonly metricLabels: { runtime: string };
  private session: SessionStats | undefined;
  private sessionStartedAt = 0;
  private lastPushAt: number | undefined;
  private streamObserver: StreamObserver | undefined;
  private videoSink: LatestFrameSink<VideoSourceTiming> | undefined;
  private latencyTracker: StreamLatencyTracker | undefined;
  private streamMetrics: StreamMetrics | undefined;

  constructor(options: GameStreamerOptions) {
    super({
      selfbotClient: options.selfbotClient,
      guildId: options.guildId,
      channelId: options.channelId,
      runtime: options.runtime ?? "mk64",
      logger,
    });
    this.options = options;
    this.metricLabels = { runtime: options.runtime ?? "mk64" };
  }

  /** Feed one BGRA frame (no-op unless a broadcast is active). */
  pushFrame(frame: Buffer, timing?: StreamFrameTiming): void {
    const sink = this.videoSink;
    if (sink === undefined || !this.frameSink) return;
    const pushAt = performance.now();
    if (this.lastPushAt !== undefined) {
      streamFrameIntervalMs.observe(
        this.metricLabels,
        pushAt - this.lastPushAt,
      );
    }
    this.lastPushAt = pushAt;
    const sourceTiming =
      timing === undefined
        ? undefined
        : {
            contentTimeMs: timing.contentTimeMs,
            availableAtMs: performance.timeOrigin + pushAt,
            ...(timing.inputReceivedAtMs === undefined
              ? {}
              : { inputReceivedAtMs: timing.inputReceivedAtMs }),
          };
    sink.writeFrame(frame, sourceTiming);
    // A slow write is backpressure showing up before the buffer gauge moves.
    streamFrameWriteMs.observe(this.metricLabels, performance.now() - pushAt);
    this.bufferMetric.set(this.videoSink?.bufferedBytes ?? 0);
  }

  override pushAudio(pcm: Buffer, contentEndMs?: number): void {
    const transport = this.audioTransport;
    if (transport === null) return;
    const availableAtMs = performance.timeOrigin + performance.now();
    if (!transport.sink.write(pcm)) this.options.onMediaOverrun?.("audio");
    if (contentEndMs !== undefined) {
      this.latencyTracker?.recordAudioSource({
        pcmBytes: pcm.byteLength,
        contentEndMs,
        availableAtMs,
      });
    }
  }

  protected override beforeActorStop(): void {
    this.streamMetrics?.close();
    this.sendToActor({ type: "SHUTDOWN" });
  }

  protected async buildEncoder(signal: AbortSignal): Promise<EncoderHandles> {
    // Audio transport creation is the only awaited preparation step. Do it
    // before publishing session state so a STOP that cancels this invoke cannot
    // resume later, start the emulator, or notify a session-end callback.
    const { format } = this.options;
    const audioTransport = await createAudioTransport(format.audioSampleRate);
    if (signal.aborted) {
      audioTransport.close();
      throw new DOMException("encoder preparation aborted", "AbortError");
    }

    const metrics = createStreamMetrics(this.metricLabels.runtime);
    this.streamMetrics = metrics;
    const latencyTracker = new StreamLatencyTracker(
      createLatencyObservations(metrics),
      format.audioSampleRate,
    );
    this.latencyTracker = latencyTracker;
    const bgra = new LatestFrameSink<VideoSourceTiming>({
      frameBytes: frameBytes(format),
      maxBufferedFrames: MAX_BUFFERED_FRAMES,
      onFrameEvicted: (timing) => {
        streamFramesDroppedTotal.inc(this.metricLabels);
        if (this.session) this.session.framesDropped++;
        latencyTracker.recordDroppedVideoSource(timing);
      },
      onFrameDelivered: (timing) => {
        if (this.session) this.session.framesPushed++;
        if (timing !== undefined) latencyTracker.recordVideoSource(timing);
      },
    });
    this.videoSink = bgra;
    // Scale the 4:3 game into an aspect-correct content box, then pillarbox it onto
    // a black 16:9 canvas for Discord (see prepareStream `pad`).
    const { content, canvas } = computeLetterbox(
      this.options.displayAspect ?? DISPLAY_ASPECT,
      this.options.canvasHeight,
    );
    const session = newSessionStats();
    const observer = createStreamObserver(session, { latencyTracker, metrics });
    this.session = session;
    this.sessionStartedAt = performance.now();
    this.lastPushAt = undefined;
    this.streamObserver = observer;

    // Stand up the loopback audio transport before ffmpeg launches so its client
    // connect succeeds immediately. pushAudio writes into the transport sink; the
    // (only) connection pipes it to ffmpeg's audio input.
    this.audioTransport = audioTransport;

    const { command, output, promise } = prepareStream(bgra, {
      observer,
      width: content.width,
      height: content.height,
      pad: canvas,
      frameRate: this.options.frameRate,
      videoCodec: "H264",
      bitrateVideo: this.options.bitrateKbps,
      bitrateVideoMax: this.options.bitrateMaxKbps,
      includeAudio: true,
      // Game audio arrives out-of-band as raw PCM (the emulator emits frames and
      // samples on separate paths), so it can't ride the rawvideo input — ffmpeg
      // reads it from the loopback socket and muxes it into the broadcast.
      audioInput: {
        source: audioTransport.source,
        inputOptions: audioTransport.inputOptions,
      },
      minimizeLatency: true,
      lowLatencyMux: this.options.lowLatencyMux,
      lowDelayAudio: this.options.lowDelayAudio,
      customInputOptions: [
        "-f",
        "rawvideo",
        // Frames arrive BGRA, as the game reads its framebuffer back.
        // Declaring rgba here swaps red/blue in the broadcast; ffmpeg drops
        // the X byte converting to yuv420p.
        "-pix_fmt",
        this.options.pixelFormat ?? "bgra",
        "-video_size",
        `${String(format.width)}x${String(format.height)}`,
        // ffmpeg assigns presentation timestamps from this rate, so it must
        // match the rate the engine delivers frames at.
        "-framerate",
        String(format.fps),
        // Raw BGRA is fully described above; the minimum legal probe size
        // prevents ffmpeg waiting on a live pipe before it begins encoding.
        "-probesize",
        "32",
      ],
      // Raw-frame input → keep hardwareAcceleratedDecoding off; Encoders.vaapi()
      // then uploads frames to the GPU (format=nv12|vaapi, hwupload) and encodes
      // with h264_vaapi. Software libx264 is the no-GPU fallback (local/arm64).
      encoder: this.options.hardwareAcceleration
        ? Encoders.vaapi({
            device: this.options.vaapiDevice,
            asyncDepth: this.options.encoderAsyncDepth,
          })
        : Encoders.software({
            x264: { preset: "ultrafast", tune: "zerolatency" },
          }),
    });

    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      bgra.end();
      audioTransport.close();
      command.kill("SIGKILL");
    };
    signal.addEventListener("abort", stop, { once: true });
    void (async () => {
      try {
        await promise;
      } catch {
        // The stream lifecycle reports encoder errors and awaits shutdown.
      } finally {
        signal.removeEventListener("abort", stop);
      }
    })();
    logger.info("Go-Live stream started");
    this.options.onEncoderStarted();
    return {
      sink: bgra,
      output: this.options.recordMux?.(output) ?? output,
      playing: promise,
      stop,
    };
  }

  protected override async afterLeaveVoice(): Promise<void> {
    this.resetStreamMetrics();
    const hadSession = this.session !== undefined;
    this.logSessionSummary();
    logger.info("Go-Live stream stopped");
    await notifyStreamSessionEnded(hadSession, this.options.onSessionEnded);
  }

  protected override playOptions(): Partial<PlayStreamOptions> {
    const base: Partial<PlayStreamOptions> = {
      type: "go-live",
      videoPlayoutDelayMaxMs: this.options.videoPlayoutDelayMaxMs,
    };
    return this.streamObserver
      ? { ...base, observer: this.streamObserver }
      : base;
  }

  private resetStreamMetrics(): void {
    this.videoSink = undefined;
    this.latencyTracker = undefined;
    this.streamMetrics?.close();
    this.streamMetrics = undefined;
    this.bufferMetric.set(0);
    this.lastPushAt = undefined;
    this.streamObserver = undefined;
  }

  private logSessionSummary(): void {
    const session = this.session;
    this.session = undefined;
    if (!session) return;

    const durationS = (performance.now() - this.sessionStartedAt) / 1000;
    const totalFrames = session.framesPushed + session.framesDropped;
    logger.info("stream session summary", {
      durationS: Math.round(durationS),
      framesPushed: session.framesPushed,
      framesDropped: session.framesDropped,
      droppedPct:
        totalFrames > 0
          ? Math.round((session.framesDropped / totalFrames) * 1000) / 10
          : 0,
      pushedFps:
        durationS > 0
          ? Math.round((session.framesPushed / durationS) * 10) / 10
          : 0,
      videoFramesSent: session.videoFramesSent,
      lateVideoFrames: session.lateVideoFrames,
      latePct:
        session.videoFramesSent > 0
          ? Math.round(
              (session.lateVideoFrames / session.videoFramesSent) * 1000,
            ) / 10
          : 0,
      lastSpeedRatio: session.lastSpeedRatio,
    });
  }
}
