import { Counter, Gauge, Histogram } from "prom-client";
import { registry } from "@shepherdjerred/discord-plays-core/observability/metrics.ts";
import type { Logger } from "@shepherdjerred/discord-plays-core/logger.ts";
import type { DriverFeedReport } from "@shepherdjerred/discord-plays-core/driver-feed/protocol.ts";
import type { NativeGameId } from "#src/games/formats.ts";
import type { RuntimeMediaDiagnostics } from "#src/runtime/media-peer.ts";

const milliseconds = [2, 4, 8, 16, 25, 33, 50, 66, 100, 150, 250, 500, 1000];
const frames = new Counter({
  name: "arcade_media_frames_total",
  help: "Arcade frame events by pipeline stage",
  labelNames: ["game", "stage"],
  registers: [registry],
});
const frameGap = new Histogram({
  name: "arcade_media_frame_gap_ms",
  help: "Time between Arcade frame events at a pipeline stage in milliseconds",
  labelNames: ["game", "stage"],
  buckets: milliseconds,
  registers: [registry],
});
const readback = new Histogram({
  name: "arcade_media_readback_ms",
  help: "Arcade headless browser canvas readback duration in milliseconds",
  labelNames: ["game"],
  buckets: milliseconds,
  registers: [registry],
});
const bridgeBacklog = new Gauge({
  name: "arcade_media_bridge_video_backlog_bytes",
  help: "Peak queued Arcade runtime video bytes in the last report",
  labelNames: ["game"],
  registers: [registry],
});
const decoderResets = new Counter({
  name: "arcade_media_decoder_resets_total",
  help: "Decoder queue resets reported by admitted Arcade browser viewers",
  labelNames: ["game"],
  registers: [registry],
});

type GapStage = "capture" | "output" | "driver_encoded";
type CountStage =
  | "captured"
  | "capture_busy"
  | "capture_backlog"
  | "bridge_evicted"
  | "output"
  | "repeated"
  | "superseded"
  | "driver_encoded"
  | "browser_painted"
  | "browser_decode_skipped";

export class NativeMediaDiagnostics {
  private readonly totals: Partial<Record<CountStage, number>> = {};
  private readonly lastFrameAt: Partial<Record<GapStage, number>> = {};
  private lastAnomalyAt = -Infinity;
  private resets = 0;
  private encoderRun = 0;

  constructor(
    private readonly game: NativeGameId,
    private readonly sessionId: string,
    private readonly logger: Logger,
  ) {}

  encoderStarted(): void {
    this.encoderRun++;
    this.logger.info("Arcade video encoder started", {
      game: this.game,
      sessionId: this.sessionId,
      encoderRun: this.encoderRun,
    });
  }

  capture(timeMs: number, superseded: boolean): void {
    this.count("captured", 1);
    if (superseded) this.count("superseded", 1);
    this.frameInterval("capture", timeMs);
  }

  output(repeated: boolean): void {
    this.count("output", 1);
    if (repeated) this.count("repeated", 1);
    this.frameInterval("output", performance.now());
  }

  driverEncoded(): void {
    this.count("driver_encoded", 1);
    this.frameInterval("driver_encoded", performance.now());
  }

  runtime(report: RuntimeMediaDiagnostics): void {
    const { captureBusy = 0, captureBacklog = 0, bridgeEvicted = 0 } = report;
    this.count("capture_busy", captureBusy);
    this.count("capture_backlog", captureBacklog);
    this.count("bridge_evicted", bridgeEvicted);
    for (const sample of report.readbackMs ?? [])
      readback.observe({ game: this.game }, sample);
    bridgeBacklog.set({ game: this.game }, report.peakBacklogBytes);
    if (captureBusy + captureBacklog + bridgeEvicted > 0) {
      this.anomaly("Arcade runtime skipped video frames", {
        captureBusy,
        captureBacklog,
        bridgeEvicted,
        peakBacklogBytes: report.peakBacklogBytes,
      });
    }
  }

  playback(report: DriverFeedReport): void {
    this.count("browser_painted", report.painted);
    this.count("browser_decode_skipped", report.skipped);
    if (report.resets === 0) return;
    this.resets += report.resets;
    decoderResets.inc({ game: this.game }, report.resets);
    this.anomaly("Arcade browser recovered its decoder", {
      resets: report.resets,
      skipped: report.skipped,
    });
  }

  close(): void {
    bridgeBacklog.remove({ game: this.game });
    this.logger.info("Arcade session video summary", {
      game: this.game,
      sessionId: this.sessionId,
      frames: this.totals,
      decoderResets: this.resets,
      encoderRuns: this.encoderRun,
    });
  }

  private count(stage: CountStage, value: number): void {
    if (value === 0) return;
    this.totals[stage] = (this.totals[stage] ?? 0) + value;
    frames.inc({ game: this.game, stage }, value);
  }

  private frameInterval(stage: GapStage, timeMs: number): void {
    const previous = this.lastFrameAt[stage];
    this.lastFrameAt[stage] = timeMs;
    if (previous === undefined || previous > timeMs) return;
    const gapMs = timeMs - previous;
    frameGap.observe({ game: this.game, stage }, gapMs);
    if (gapMs >= 100) this.anomaly("Arcade video frame gap", { stage, gapMs });
  }

  private anomaly(
    message: string,
    details: Record<string, number | string>,
  ): void {
    const now = performance.now();
    if (now - this.lastAnomalyAt < 15_000) return;
    this.lastAnomalyAt = now;
    this.logger.warn(message, {
      game: this.game,
      sessionId: this.sessionId,
      encoderRun: this.encoderRun,
      ...details,
    });
  }
}
