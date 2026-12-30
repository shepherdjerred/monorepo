// The driver feed's own ffmpeg process: raw BGRA/RGBA frames in, H.264 in FLV out.
//
// This deliberately does NOT go through discord-video-stream's `prepareStream`.
// That is the library's only spawn entry point and it muxes to NUT for Discord's
// demuxer, pillarboxes onto a 16:9 canvas, and attaches an audio input — none of
// which a browser decoder wants. The encoder *settings* are still shared: the
// VAAPI flag arrays below are lifted from `Encoders.vaapi()` and the rawvideo
// input description mirrors each game's `GameStreamer.buildEncoder`, so both
// paths describe the emulator's output identically.
//
// A second encode is affordable: h264_vaapi benchmarks at ~16.7x realtime in-pod
// and ffmpeg runs out-of-process, so it does not contend with the Bun main thread
// (where the emulator's ~30 ms p95 already sits against a 33 ms budget).

import * as Sentry from "@sentry/bun";
import type { Logger } from "#src/logger.ts";
import { contributeGauge } from "#src/observability/gauge-contribution.ts";
import { LatestFrameSink } from "#src/stream/latest-frame-sink.ts";
import {
  driverFeedAccessUnitBytes,
  driverFeedEncoderRunning,
  driverFeedFrameToUnitMs,
  driverFeedFramesEvictedTotal,
  driverFeedInputToUnitMs,
  driverFeedLatencyCorrelationFailuresTotal,
  driverFeedSinkFrames,
} from "./metrics.ts";
import type { AccessUnit } from "./annex-b.ts";
import { FlvAccessUnitReader } from "./flv.ts";
import {
  DriverFeedLatencyTracker,
  type DriverFeedFrameTiming,
} from "./latency-tracker.ts";
import {
  createFileSinkWritable,
  type DriverFeedProcess,
} from "./process-stdin.ts";

/**
 * The sink's minimum: one frame in the pipe's read buffer and one queued. Any
 * deeper and a briefly slow ffmpeg leaves a standing queue of stale frames
 * (33 ms each) in front of every new one; drivers want the newest frame, so
 * the oldest is evicted instead.
 */
const MAX_BUFFERED_FRAMES = 2;

// Profile and level are forced so the codec string handed to the browser's
// VideoDecoder is exact rather than inferred. main (profile_idc 77 = 0x4D), no
// constraint flags, level 4.0 (level_idc 40 = 0x28) — 4.0 covers every output
// size the config permits, up to 1920x1080@30.
//
// The level is spelled "40", not "4.0": h264_vaapi parses -level as an integer
// level_idc whose named constants are "4"/"4.1"/..., so "4.0" is rejected there,
// while both x264 and VAAPI accept the numeric form.
const H264_PROFILE = "main";
const H264_LEVEL = "40";
export const H264_CODEC_STRING = "avc1.4D4028";

/** Raw frames as the game hands them over. Every frame is encoded. */
export type DriverFeedSourceFormat = {
  readonly width: number;
  readonly height: number;
  readonly fps: number;
  /** Byte order of each 4-byte pixel in the framebuffer the game reads back. */
  readonly pixelFormat: "bgra" | "rgba";
};

export function driverFeedFrameBytes(source: DriverFeedSourceFormat): number {
  return source.width * source.height * 4;
}

export type DriverFeedEncoderOptions = {
  readonly source: DriverFeedSourceFormat;
  /** Square-pixel output size; see `driverFeedOutputSize`. */
  readonly output: DriverFeedOutputSize;
  /**
   * ffmpeg `scale` filter `flags`, e.g. `neighbor` to keep pixel art crisp when
   * upscaling. Omitted means ffmpeg's default (bicubic).
   */
  readonly scaleFlags?: string;
  readonly bitrateKbps: number;
  readonly bitrateMaxKbps: number;
  readonly keyframeIntervalFrames: number;
  readonly hardwareAcceleration: boolean;
  readonly vaapiDevice: string;
  readonly encoderAsyncDepth: number;
};

export type DriverFeedOutputSize = {
  readonly width: number;
  readonly height: number;
};

/**
 * Size the picture in square pixels at `height` for the game's display aspect
 * (width / height), rounding both sides to even numbers (H.264 4:2:0 requires it).
 *
 * Unlike the Go-Live path there is no pillarbox: the browser lays the canvas out
 * with CSS, so sending black bars would just waste bitrate.
 */
export function driverFeedOutputSize(
  height: number,
  displayAspect: number,
): DriverFeedOutputSize {
  const width = Math.round((height * displayAspect) / 2) * 2;
  return { width, height: Math.round(height / 2) * 2 };
}

/**
 * Build the ffmpeg argument vector. Exported so tests can assert the flags that
 * carry latency or correctness meaning without spawning anything.
 */
export function buildDriverFeedArgs(
  options: DriverFeedEncoderOptions,
): string[] {
  const out = options.output;
  const scaleFilter =
    `scale=${String(out.width)}:${String(out.height)}` +
    (options.scaleFlags === undefined ? "" : `:flags=${options.scaleFlags}`);
  // One frame of slack. A small bufsize keeps the VBR rate controller from
  // smoothing bitrate across many frames, which would show up as latency.
  const frameRate = options.source.fps;
  const bufsizeKbits = Math.max(
    Math.round(options.bitrateKbps / frameRate) * 2,
    32,
  );

  const globalOptions = options.hardwareAcceleration
    ? [
        "-init_hw_device",
        `vaapi=va:${options.vaapiDevice}`,
        "-filter_hw_device",
        "va",
      ]
    : [];
  const videoFilters = options.hardwareAcceleration
    ? [scaleFilter, "format=nv12|vaapi", "hwupload"]
    : [scaleFilter, "format=yuv420p"];
  const codecOptions = options.hardwareAcceleration
    ? [
        "-c:v",
        "h264_vaapi",
        // VBR so -b:v/-maxrate/-bufsize are honored; h264_vaapi defaults to AVBR
        // and logs "Buffering settings are ignored".
        "-rc_mode",
        "VBR",
        "-async_depth",
        String(options.encoderAsyncDepth),
      ]
    : [
        "-c:v",
        "libx264",
        "-preset",
        "ultrafast",
        "-tune",
        "zerolatency",
        // Make -g produce real IDRs rather than recovery points, so every
        // keyframe is a decoder entry point.
        "-forced-idr",
        "1",
      ];

  return [
    "-hide_banner",
    "-loglevel",
    "error",
    ...globalOptions,
    // Input: raw frames on stdin, in the byte order the game reads them back.
    "-fflags",
    "nobuffer",
    "-analyzeduration",
    "0",
    "-f",
    "rawvideo",
    "-pix_fmt",
    options.source.pixelFormat,
    "-video_size",
    `${String(options.source.width)}x${String(options.source.height)}`,
    "-framerate",
    String(frameRate),
    // Raw video is fully described above; the minimum legal probe size stops
    // ffmpeg waiting on a live pipe before it starts encoding.
    "-probesize",
    "32",
    "-i",
    "pipe:0",
    "-an",
    "-vf",
    videoFilters.join(","),
    "-r",
    String(frameRate),
    ...codecOptions,
    "-profile:v",
    H264_PROFILE,
    "-level",
    H264_LEVEL,
    "-b:v",
    `${String(options.bitrateKbps)}k`,
    "-maxrate",
    `${String(options.bitrateMaxKbps)}k`,
    "-bufsize",
    `${String(bufsizeKbits)}k`,
    // No B-frames: output order equals input order, so access units leave the
    // encoder in presentation order and the client never has to reorder.
    "-bf",
    "0",
    "-g",
    String(options.keyframeIntervalFrames),
    "-keyint_min",
    String(options.keyframeIntervalFrames),
    "-flush_packets",
    "1",
    // FLV, not raw H.264: each tag states its size, so the reader can hand a
    // frame on the moment its last byte arrives. A raw elementary stream has no
    // boundaries, and closing an access unit there means waiting for the next
    // one — a full frame interval. The flags stop the muxer seeking back to
    // patch duration/size into a pipe and skip the metadata tag nobody reads.
    "-f",
    "flv",
    "-flvflags",
    "no_duration_filesize+no_metadata",
    "pipe:1",
  ];
}

export type DriverFeedEncoderCallbacks = {
  readonly onAccessUnit: (unit: AccessUnit) => void;
};

export type DriverFeedProcessFactory = (
  executable: string,
  args: string[],
) => DriverFeedProcess;

const spawnDriverFeedProcess: DriverFeedProcessFactory = (executable, args) =>
  Bun.spawn([executable, ...args], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });

/**
 * Owns the second ffmpeg process and the frame sink feeding it.
 *
 * Failures are contained rather than propagated: this feed is additive, so a
 * dead encoder must never take down the Go-Live stream that spectators are
 * watching. Everything is logged and reported, and `running` goes false.
 */
export class DriverFeedEncoder {
  private readonly options: DriverFeedEncoderOptions;
  private readonly logger: Logger;
  private readonly callbacks: DriverFeedEncoderCallbacks;
  private readonly processFactory: DriverFeedProcessFactory;
  private readonly reader = new FlvAccessUnitReader();
  private readonly latency = new DriverFeedLatencyTracker({
    frameToUnit: (ms) => {
      driverFeedFrameToUnitMs.observe(ms);
    },
    inputToUnit: (ms) => {
      driverFeedInputToUnitMs.observe(ms);
    },
    correlationFailure: () => {
      driverFeedLatencyCorrelationFailuresTotal.inc();
    },
  });
  private sink: LatestFrameSink<DriverFeedFrameTiming> | undefined;
  private child: DriverFeedProcess | undefined;
  private stopping = false;
  /** Single-use: the reader carries stream state that must not span processes. */
  private started = false;
  private warnedSizeMismatch = false;
  private readonly frameBytes: number;
  private readonly runningMetric = contributeGauge(
    driverFeedEncoderRunning,
    "sum",
  );
  private readonly bufferedMetric = contributeGauge(
    driverFeedSinkFrames,
    "sum",
  );

  constructor(
    options: DriverFeedEncoderOptions,
    logger: Logger,
    callbacks: DriverFeedEncoderCallbacks,
    processFactory: DriverFeedProcessFactory = spawnDriverFeedProcess,
  ) {
    this.options = options;
    this.logger = logger;
    this.callbacks = callbacks;
    this.processFactory = processFactory;
    this.frameBytes = driverFeedFrameBytes(options.source);
  }

  get running(): boolean {
    return this.child !== undefined && !this.stopping;
  }

  get outputSize(): DriverFeedOutputSize {
    return this.options.output;
  }

  start(): void {
    if (this.started) {
      throw new Error(
        "DriverFeedEncoder is single-use; construct a new one per session",
      );
    }
    this.started = true;
    this.stopping = false;
    const args = buildDriverFeedArgs(this.options);
    const executable = Bun.env["FFMPEG_PATH"] ?? "ffmpeg";
    this.logger.info("driver feed encoder starting", {
      output: this.outputSize,
      hardwareAcceleration: this.options.hardwareAcceleration,
    });

    let child: DriverFeedProcess;
    try {
      child = this.processFactory(executable, args);
    } catch (error) {
      this.logger.error("driver feed ffmpeg failed to spawn", error);
      Sentry.captureException(error);
      this.runningMetric.close();
      this.bufferedMetric.close();
      return;
    }
    this.child = child;
    this.runningMetric.set(1);

    const sink = new LatestFrameSink<DriverFeedFrameTiming>({
      frameBytes: this.frameBytes,
      maxBufferedFrames: MAX_BUFFERED_FRAMES,
      onFrameEvicted: () => {
        driverFeedFramesEvictedTotal.inc();
      },
      onFrameDelivered: (timing) => {
        // Only frames that reach ffmpeg can become access units, so this is
        // where the frame-to-unit pairing starts.
        if (timing !== undefined) this.latency.frameDelivered(timing);
      },
    });
    this.sink = sink;
    const stdinWritable = createFileSinkWritable(child.stdin, (error) => {
      // EPIPE once ffmpeg exits is expected during teardown; anything else is not.
      if (this.stopping) return;
      this.logger.error("driver feed ffmpeg stdin failed", error);
    });
    sink.pipe(stdinWritable);

    void this.consumeStdout(child);
    void this.consumeStderr(child);
    void this.watchExit(child);
  }

  private async consumeStdout(child: DriverFeedProcess): Promise<void> {
    try {
      for await (const chunk of child.stdout) {
        // A stopped process can still have data queued in the pipe. Its
        // output belongs to the old session and must never reach the new hub.
        if (this.child !== child || this.stopping) break;
        let units: AccessUnit[];
        try {
          units = this.reader.push(Buffer.from(chunk));
        } catch (error) {
          // FLV has no resync point, so a framing error ends this encoder. The
          // Go-Live stream is unaffected; the feed is down until the next session.
          this.logger.error("driver feed output is not valid FLV", error);
          Sentry.captureException(error);
          this.stop();
          return;
        }
        for (const unit of units) {
          this.latency.unitReady();
          driverFeedAccessUnitBytes.observe(unit.bytes.length);
          this.callbacks.onAccessUnit(unit);
        }
      }
    } catch (error) {
      if (!this.stopping) {
        this.logger.error("driver feed stdout read failed", error);
      }
    }
  }

  private async consumeStderr(child: DriverFeedProcess): Promise<void> {
    const decoder = new TextDecoder();
    try {
      for await (const chunk of child.stderr) {
        this.logger.error("driver feed ffmpeg", {
          stderr: decoder.decode(chunk, { stream: true }).trim(),
        });
      }
    } catch {
      // Stream closed during teardown.
    }
  }

  private async watchExit(child: DriverFeedProcess): Promise<void> {
    const code = await child.exited;
    const signal = child.signalCode;
    if (!this.stopping) {
      this.logger.error("driver feed ffmpeg exited unexpectedly", {
        code,
        signal,
      });
      Sentry.captureException(
        new Error(
          `driver feed ffmpeg exited unexpectedly (code=${String(code)} signal=${String(signal)})`,
        ),
      );
    }
    this.markStopped(child);
  }

  /**
   * Feed one composited frame in the source pixel format. No-op when the encoder is down.
   * `inputReceivedAtMs` is the receipt time of the earliest input this frame is
   * the first to reflect, on the InputLatencyTracker clock.
   */
  pushFrame(frame: Buffer, inputReceivedAtMs?: number): void {
    const sink = this.sink;
    if (sink === undefined || !this.running) return;
    if (frame.length !== this.frameBytes) {
      // ffmpeg was told a fixed -video_size, so a VI mode change would desync
      // the whole raw stream rather than produce one bad frame. Drop it. The
      // Go-Live path is sized the same way and each engine keeps one frame
      // size, so this firing at all means an assumption both encoders share
      // has broken.
      if (!this.warnedSizeMismatch) {
        this.warnedSizeMismatch = true;
        this.logger.warn("driver feed dropping frames of unexpected size", {
          expected: this.frameBytes,
          received: frame.length,
        });
      }
      driverFeedFramesEvictedTotal.inc();
      return;
    }
    sink.writeFrame(frame, {
      pushedAtMs: performance.timeOrigin + performance.now(),
      ...(inputReceivedAtMs === undefined ? {} : { inputReceivedAtMs }),
    });
    this.bufferedMetric.set(sink.bufferedBytes / this.frameBytes);
  }

  stop(): void {
    const child = this.child;
    if (child === undefined) return;
    this.stopping = true;
    try {
      this.sink?.end();
    } catch (error) {
      this.logger.warn("driver feed sink end failed", error);
    }
    child.kill("SIGTERM");
    this.markStopped(child);
  }

  private markStopped(child: DriverFeedProcess): void {
    // Ignore a late error/exit from a process that stop() already invalidated.
    // In particular it must not zero the process-global running gauge after a
    // replacement encoder has started.
    if (this.child !== child) return;
    this.child = undefined;
    this.sink = undefined;
    this.runningMetric.close();
    this.bufferedMetric.close();
  }
}
