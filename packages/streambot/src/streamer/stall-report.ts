import { reportStreambotError } from "@shepherdjerred/streambot/observability/bugsink.ts";
import { streamCrashesTotal } from "@shepherdjerred/streambot/observability/metrics.ts";
import type { PipelineMode } from "@shepherdjerred/streambot/machine/types.ts";
import { STALL_AFTER_SECONDS } from "@shepherdjerred/streambot/observability/stream-observer.ts";
import type {
  SendStall,
  SendStallReason,
} from "@shepherdjerred/streambot/streamer/audio-ports.ts";
import type {
  StallDisposition,
  StallInfo,
  StallListener,
} from "@shepherdjerred/streambot/streamer/stream-errors.ts";
import { logger } from "@shepherdjerred/streambot/util/logger.ts";

// The send-side stall log keeps the mixer's module name so existing log queries still match it.
const sendStallLog = logger.child("voice-mixer");

export type StallReport = {
  readonly pipelineMode: PipelineMode;
  readonly transport: string;
  readonly lastMediaSeconds: number | undefined;
  readonly reason: string;
  /** Media offset the current ffmpeg invocation started at, kept current across live seeks. */
  readonly offsetSeconds: number;
  /** Set only by the send-side watchdog: why the last music frame did not land. */
  readonly sendDropReason?: SendStallReason;
};

/**
 * Turn a detected stall into the resume position a listener acts on, hand it to the listener, and
 * count it as a crash when the listener recovers from it.
 *
 * A recovered stall IS a mid-stream segment death, so it is counted alongside crash and
 * ended-short — otherwise aborting the actor leaves the segment outcome at "ended" and the recovery
 * goes uncounted, which makes the `stall` kind on that counter permanently empty. A held stall is
 * not a death: the segment keeps running, so it is not counted.
 *
 * The resume position comes from the producer's last DELIVERED media time, not from the wall-clock
 * position tracker: that tracker over-counts when ffmpeg was producing below realtime before it
 * froze, and resuming from an over-counted position skips media nobody saw. With no media time
 * parsed yet the segment start is the only honest answer — and it is all the send-side detector can
 * offer anyway, since in that case ffmpeg was producing fine and the transport was the problem.
 */
export function reportStall(
  report: StallReport,
  listener: StallListener | null,
): void {
  if (listener === null) return;
  const positionSeconds =
    report.lastMediaSeconds === undefined
      ? report.offsetSeconds
      : report.offsetSeconds + report.lastMediaSeconds;
  const info: StallInfo = {
    positionSeconds,
    reason: report.reason,
    ...(report.sendDropReason === undefined
      ? {}
      : { sendDropReason: report.sendDropReason }),
  };
  if (listener(info) === "hold") return;
  streamCrashesTotal.inc({
    transport: report.transport,
    pipeline: report.pipelineMode,
    kind: "stall",
  });
  reportStreambotError(
    new Error(report.reason),
    {
      component: "streamer",
      operation: "stream.stall",
      kind: "stall",
      transport: report.transport,
      pipeline: report.pipelineMode,
      sendDropReason: report.sendDropReason,
    },
    [
      "streambot-stream-stall",
      report.transport,
      report.pipelineMode,
      report.sendDropReason ?? "ffmpeg",
    ],
  );
}

/**
 * Bind one segment's pipeline, transport and live offset to its two stall detectors. The offset and
 * listener are read when a stall fires, not when the segment starts: a live seek moves the offset,
 * and a session teardown clears the listener.
 */
export function segmentStallReporter(segment: {
  readonly pipelineMode: PipelineMode;
  readonly transport: string;
  readonly offsetSeconds: () => number;
  readonly listener: () => StallListener | null;
}): {
  /** The ffmpeg progress watchdog: the producer stopped producing. */
  readonly ffmpeg: (lastMediaSeconds: number | undefined) => void;
  /** The mixer's send-side watchdog: frames arrive and none reaches the wire. */
  readonly send: (stall: SendStall) => void;
} {
  const report = (
    stall: Pick<StallReport, "lastMediaSeconds" | "reason" | "sendDropReason">,
  ): void => {
    reportStall(
      {
        pipelineMode: segment.pipelineMode,
        transport: segment.transport,
        offsetSeconds: segment.offsetSeconds(),
        ...stall,
      },
      segment.listener(),
    );
  };
  return {
    ffmpeg: (lastMediaSeconds) => {
      report({
        lastMediaSeconds,
        reason: `ffmpeg produced no output for ${String(STALL_AFTER_SECONDS)}s`,
      });
    },
    send: (stall) => {
      report({
        lastMediaSeconds: undefined,
        reason: "no audio frame reached the voice connection",
        sendDropReason: stall.lastDropReason,
      });
    },
  };
}

/**
 * Decide what a stall should do to playback.
 *
 * A send-side stall in a room with nobody to hear it is a hold. Discord can stop accepting our audio
 * once the last listener leaves, and treating that as a broken track burns the queue — each retry
 * stalls again, and the crash budget then marks the item failed and advances — until the alone
 * timer ends the room anyway. Holding keeps the current item and spends no retry; the alone timer
 * still ends the room, and if someone rejoins and frames land again, playback simply continues.
 *
 * Every other stall recovers: an ffmpeg stall (no send reason) always, and a send stall whenever
 * someone is listening, whatever the reason.
 */
export function stallDisposition(
  info: StallInfo,
  room: { readonly alone: boolean },
): StallDisposition {
  return info.sendDropReason !== undefined && room.alone ? "hold" : "recover";
}

/** Log a send-side stall with its drop reason at the level its disposition deserves. */
export function logSendStall(
  info: StallInfo,
  disposition: StallDisposition,
): void {
  if (info.sendDropReason === undefined) return;
  const fields = {
    dropReason: info.sendDropReason,
    positionSeconds: info.positionSeconds,
  };
  if (disposition === "hold") {
    sendStallLog.info(
      "audio is not landing in an empty voice channel; holding the current item",
      fields,
    );
    return;
  }
  sendStallLog.error("no audio frame reached the voice connection", fields);
}
