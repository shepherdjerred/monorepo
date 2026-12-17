import {
  GoLiveStreamLease,
  type GoLiveReleaseReason,
  type GoLiveStreamHost,
  type GoLiveTransition,
} from "@shepherdjerred/discord-video-stream";
import { logger } from "@shepherdjerred/streambot/util/logger.ts";

const log = logger.child("go-live");

/**
 * The Go Live stream lease for one userbot account.
 *
 * One account carries at most one Go Live stream, so the lease belongs to the account's root
 * streamer and is shared with its playback handles. Consecutive video segments — the next item, a
 * subtitle change, a crash or hardware→software retry — send on the same stream, so viewers see the
 * picture change instead of the stream ending and a new one starting. Every transition is logged
 * with what it did, so a stream that does restart between items says why.
 */
export function createGoLiveLease(
  streamer: GoLiveStreamHost,
): GoLiveStreamLease {
  return new GoLiveStreamLease(streamer, {
    onTransition: logTransition,
    onRelease: (reason: GoLiveReleaseReason) => {
      log.info("go live stream released", { reason });
    },
  });
}

function logTransition(transition: GoLiveTransition): void {
  switch (transition.kind) {
    case "created": {
      log.info("go live stream opened");
      return;
    }
    case "reused": {
      log.info("go live stream kept across segments", {
        idleMs: Math.round(transition.idleMs),
      });
      return;
    }
    case "renegotiated": {
      log.info("go live video attributes renegotiated", {
        idleMs: Math.round(transition.idleMs),
        from: formatLabel(transition.from),
        to: formatLabel(transition.to),
      });
      return;
    }
    case "recreated": {
      log.warn("go live stream recreated", { reason: transition.reason });
      return;
    }
    case "rearmed": {
      log.warn("go live packetizer re-armed on the live stream", {
        reason: transition.reason,
      });
      return;
    }
  }
}

function formatLabel(format: {
  codec: string;
  width: number;
  height: number;
  fps: number;
}): string {
  return `${format.codec} ${String(format.width)}x${String(format.height)}@${String(format.fps)}`;
}
