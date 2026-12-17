import {
  observeTransfer,
  type TransferHealth,
} from "#domain/transfer-health.ts";

type Interval = {
  state: string;
  progress: number;
  minutes: number;
  isolatedFailure?: true;
};

// Deterministic qBittorrent observations. Gaps have no observations at all.
export function replayTransfer(intervals: readonly Interval[]) {
  let health: TransferHealth | null = null;
  let at = 0;
  let firstReplaceMinute: number | null = null;
  const phases = new Set<TransferHealth["phase"]>();
  for (const interval of intervals) {
    for (let tick = 0; tick < interval.minutes; tick++, at++) {
      if (interval.state === "gap") continue;
      health = observeTransfer(health, {
        at: at * 60_000,
        size: 1_000_000_000,
        state: interval.state,
        progress: interval.progress,
        ...(interval.isolatedFailure === true ? { isolatedFailure: true } : {}),
      });
      phases.add(health.phase);
      if (health.replace) firstReplaceMinute ??= at;
    }
  }
  return { firstReplaceMinute, phases: [...phases], final: health?.phase };
}

export function simulateRecovery() {
  const stalled = { state: "stalledDL", progress: 0, minutes: 11 };
  const interrupted = { state: "downloading", progress: 0.25, minutes: 31 };
  const failed = {
    state: "error",
    progress: 0.05,
    minutes: 1,
    isolatedFailure: true,
  } as const;
  const missing = { ...failed, state: "missingFiles", progress: 0.5 };
  return {
    evidence: "synthetic_observations_production_transfer_policy",
    noFirstByte: replayTransfer([stalled]),
    noFurtherProgress: replayTransfer([interrupted]),
    clientFailure: replayTransfer([failed]),
    missingFiles: replayTransfer([missing]),
    confirmedFailure: replayTransfer([{ ...failed, minutes: 2 }]),
    confirmedMissingFiles: replayTransfer([{ ...missing, minutes: 2 }]),
    unconfirmedFailure: replayTransfer([
      { state: "error", progress: 0.05, minutes: 2 },
    ]),
    interruptedPolling: replayTransfer([
      { ...stalled, minutes: 6 },
      { state: "gap", progress: 0, minutes: 60 },
      { ...stalled, minutes: 6 },
    ]),
    suspended: replayTransfer([
      { state: "queuedDL", progress: 0, minutes: 30 },
      { state: "pausedDL", progress: 0, minutes: 30 },
      { state: "checkingDL", progress: 0, minutes: 30 },
      { state: "unknown", progress: 0, minutes: 30 },
      { ...stalled, minutes: 10 },
    ]),
    progressBeforeDeadline: replayTransfer([
      { ...stalled, minutes: 10 },
      { ...interrupted, minutes: 30 },
      { state: "uploading", progress: 1, minutes: 1 },
    ]),
  };
}
