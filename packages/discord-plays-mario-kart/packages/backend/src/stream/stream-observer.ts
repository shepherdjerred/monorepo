// Maps the discord-video-stream fork's StreamObserver callbacks onto the
// Prometheus metrics + structured logs used to root-cause stream latency.
// Adapted from streambot's stream-observer (packages/streambot/src/
// observability/stream-observer.ts) — that module can't be imported across the
// nested workspaces, and this pipeline differs: rawvideo input means hardware
// use shows on the ENCODE side (h264_vaapi/hwupload), not `-hwaccel`.
//
// The headline signal is the realtime speed ratio derived from `timemark`
// (media time) advance vs wall clock between progress callbacks — sustained
// below ~1.0 means the encoder cannot keep up with the 30fps frame feed.
import type { StreamObserver } from "@shepherdjerred/discord-video-stream";
import { logger } from "#src/logger.ts";
import {
  streamAvContentSkewAbsMs,
  streamInputToPacketReadyMs,
  streamInputToSendCompleteMs,
  streamLatencyCorrelationFailuresTotal,
  streamPacketReadyDelayMs,
  streamSendCompleteDelayMs,
  streamSendFrametimeRatio,
  streamSendLateFramesTotal,
  streamSendIntervalMs,
} from "#src/observability/metrics.ts";
import type { StreamMetrics } from "./session-metrics.ts";
import type {
  StreamLatencyTracker,
  StreamLatencyObservations,
} from "#src/stream/stream-latency-tracker.ts";

/** Aggregates over one Go-Live session, logged as a summary on stop. */
export type SessionStats = {
  framesPushed: number;
  framesDropped: number;
  videoFramesSent: number;
  lateVideoFrames: number;
  lastSpeedRatio: number | undefined;
};

export function newSessionStats(): SessionStats {
  return {
    framesPushed: 0,
    framesDropped: 0,
    videoFramesSent: 0,
    lateVideoFrames: 0,
    lastSpeedRatio: undefined,
  };
}

/** Parse an ffmpeg `timemark` ("HH:MM:SS.ss", possibly negative) to seconds;
 *  undefined if unparseable. */
export function parseTimemarkSeconds(timemark?: string): number | undefined {
  if (timemark === undefined) return undefined;
  const sign = timemark.startsWith("-") ? -1 : 1;
  const parts = timemark.replace(/^-/, "").split(":");
  if (parts.length !== 3) return undefined;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  const s = Number(parts[2]);
  return [h, m, s].every((n) => Number.isFinite(n))
    ? sign * (h * 3600 + m * 60 + s)
    : undefined;
}

/** Whether the ffmpeg command line engaged the VAAPI hardware ENCODER. */
export function commandUsesHardwareEncode(command: string): boolean {
  return command.includes("h264_vaapi") || command.includes("hwupload");
}

// Sustained-slowness warning: this many consecutive sub-realtime progress
// samples (~1/s) before warning, and at most one warning per minute.
const SLOW_SAMPLES_BEFORE_WARN = 5;
const SLOW_WARN_INTERVAL_MS = 60_000;
const SLOW_RATIO_THRESHOLD = 0.95;

export function createLatencyObservations(
  metrics: StreamMetrics,
): StreamLatencyObservations {
  const { runtime } = metrics;
  return {
    observePacketReady: (kind, delayMs) => {
      streamPacketReadyDelayMs.observe({ runtime, kind }, delayMs);
    },
    observeSendComplete: (kind, delayMs) => {
      streamSendCompleteDelayMs.observe({ runtime, kind }, delayMs);
    },
    observeInputToPacketReady: (delayMs) => {
      streamInputToPacketReadyMs.observe({ runtime }, delayMs);
    },
    observeInputToSendComplete: (delayMs) => {
      streamInputToSendCompleteMs.observe({ runtime }, delayMs);
    },
    observeAvContentOffset: (offsetMs) => {
      metrics.avOffset.set(offsetMs);
      streamAvContentSkewAbsMs.observe({ runtime }, Math.abs(offsetMs));
    },
    correlationFailure: (kind, reason) => {
      streamLatencyCorrelationFailuresTotal.inc({ runtime, kind, reason });
    },
    videoSourceDepth: (depth) => {
      metrics.sourceDepth.set(depth);
    },
    sendInterval: (kind, intervalMs) => {
      streamSendIntervalMs.observe({ runtime, kind }, intervalMs);
    },
  };
}

export type StreamObserverOptions = {
  metrics: StreamMetrics;
  now?: () => number;
  latencyTracker?: StreamLatencyTracker;
};

type SpeedTrackerState = {
  prevMediaSeconds: number | undefined;
  prevWallMs: number | undefined;
  slowSamples: number;
  lastSlowWarnAt: number | undefined;
};

function trackSlowEncodeRatio(
  state: SpeedTrackerState,
  ratio: number,
  wallMs: number,
): void {
  if (ratio >= SLOW_RATIO_THRESHOLD) {
    state.slowSamples = 0;
    return;
  }
  state.slowSamples++;
  const warnDue =
    state.lastSlowWarnAt === undefined ||
    wallMs - state.lastSlowWarnAt >= SLOW_WARN_INTERVAL_MS;
  if (warnDue && state.slowSamples >= SLOW_SAMPLES_BEFORE_WARN) {
    state.lastSlowWarnAt = wallMs;
    logger.warn("ffmpeg encode running below realtime", {
      speedRatio: ratio,
      consecutiveSlowSamples: state.slowSamples,
    });
  }
}

function observeTimemarkSpeed(
  state: SpeedTrackerState,
  mediaSeconds: number | undefined,
  wallMs: number,
  target: { metrics: StreamMetrics; session: SessionStats },
): void {
  if (mediaSeconds === undefined) return;
  if (state.prevMediaSeconds !== undefined && state.prevWallMs !== undefined) {
    const deltaMedia = mediaSeconds - state.prevMediaSeconds;
    const deltaWall = (wallMs - state.prevWallMs) / 1000;
    // Require deltaMedia > 0 (not >= 0): two samples with the same
    // timemark would otherwise write ratio=0, indistinguishable from
    // "catastrophically behind realtime" on the dashboard.
    if (deltaWall > 0 && deltaMedia > 0) {
      const ratio = deltaMedia / deltaWall;
      target.metrics.speedRatio.set(ratio);
      target.session.lastSpeedRatio = ratio;
      trackSlowEncodeRatio(state, ratio, wallMs);
    }
  }
  state.prevMediaSeconds = mediaSeconds;
  state.prevWallMs = wallMs;
}

/**
 * Build the observer for one Go-Live session. `session` accumulates the
 * stop-time summary; the clock and source-media correlation are injectable.
 */
export function createStreamObserver(
  session: SessionStats,
  options: StreamObserverOptions,
): StreamObserver {
  const { runtime } = options.metrics;
  const now = options.now ?? (() => performance.timeOrigin + performance.now());
  const speedState: SpeedTrackerState = {
    prevMediaSeconds: undefined,
    prevWallMs: undefined,
    slowSamples: 0,
    lastSlowWarnAt: undefined,
  };

  return {
    onCommand: (command) => {
      const engaged = commandUsesHardwareEncode(command);
      options.metrics.hardware.set(engaged ? 1 : 0);
      logger.info("ffmpeg command", { command, hwEncodeEngaged: engaged });
    },
    onCodecData: (data) => {
      logger.info("ffmpeg input codec", {
        video: data.video,
        videoDetails: data.video_details,
      });
    },
    onProgress: (progress) => {
      if (typeof progress.currentFps === "number") {
        options.metrics.fps.set(progress.currentFps);
      }
      if (typeof progress.currentKbps === "number") {
        options.metrics.bitrate.set(progress.currentKbps);
      }
      observeTimemarkSpeed(
        speedState,
        parseTimemarkSeconds(progress.timemark),
        now(),
        { metrics: options.metrics, session },
      );
    },
    onPacketReady: (stats) => {
      options.latencyTracker?.onPacketReady(stats);
    },
    onSendStats: (stats) => {
      options.latencyTracker?.onSendStats(stats);
      streamSendFrametimeRatio.observe(
        { runtime, kind: stats.kind },
        stats.ratio,
      );
      if (stats.kind === "video") session.videoFramesSent++;
      if (stats.ratio > 1) {
        streamSendLateFramesTotal.inc({ runtime, kind: stats.kind });
        if (stats.kind === "video") session.lateVideoFrames++;
      }
    },
  };
}
