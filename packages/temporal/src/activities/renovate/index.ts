import { safeHeartbeat } from "#activities/agent/agent-task-runtime.ts";
import { dispatchRenovateBundle } from "./dispatch.ts";
import { rankRenovateUpdates } from "./ranking.ts";
import { createRenovateStore } from "./store.ts";

export const renovateAutomationActivities = {
  async refreshRenovateRanking() {
    const startedAt = new Date();
    const store = createRenovateStore();
    const ranking = await collectAndSaveRanking(store, startedAt);
    await store.writeScanAttempt({
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      status: "succeeded",
      baseSha: ranking.baseSha,
    });
    return {
      scannedAt: ranking.scannedAt,
      baseSha: ranking.baseSha,
      coverage: ranking.coverage,
      total: ranking.candidates.length,
    };
  },
  async dispatchRenovateBundle(
    input: Parameters<typeof dispatchRenovateBundle>[0],
  ) {
    safeHeartbeat({ phase: "renovate-dispatch" });
    const heartbeat = setInterval(() => {
      safeHeartbeat({ phase: "renovate-dispatch" });
    }, 15_000);
    try {
      return await dispatchRenovateBundle(input);
    } finally {
      clearInterval(heartbeat);
    }
  },
};

async function collectAndSaveRanking(
  store: ReturnType<typeof createRenovateStore>,
  startedAt: Date,
) {
  try {
    const collected = await rankRenovateUpdates(startedAt);
    const ranking = await store.writeRanking(
      collected.snapshot,
      collected.artifact,
    );
    return ranking;
  } catch (error: unknown) {
    // Runner diagnostics may contain registry authentication details. The
    // persisted status is intentionally limited to this operational summary.
    await store.writeScanAttempt({
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      status: "failed",
      reason: "The Renovate scan or snapshot write failed. See Temporal.",
    });
    throw error;
  }
}
