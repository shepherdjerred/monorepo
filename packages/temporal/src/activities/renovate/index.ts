import { Context } from "@temporalio/activity";
import { RENOVATE_MAX_SCAN_AGE_MS } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { safeHeartbeat } from "#activities/agent/agent-task-runtime.ts";
import { readLatestRenovateEnrichment } from "#activities/ops/renovate-delta/s3-cache.ts";
import { MAX_OFFERED_CANDIDATES } from "./bundle-choice.ts";
import type { RenovateBundleInput } from "./bundle.ts";
import {
  dispatchRenovateBundle,
  finishIsolatedRenovateDispatch,
  prepareIsolatedRenovateDispatch,
} from "./dispatch.ts";
import { candidatesForDispatch } from "./dispatch-state.ts";
import { rankRenovateUpdates } from "./ranking.ts";
import { createRenovateStore } from "./store.ts";

async function withDispatchHeartbeat<T>(
  phase: string,
  run: () => Promise<T>,
): Promise<T> {
  safeHeartbeat({ phase });
  const heartbeat = setInterval(() => {
    safeHeartbeat({ phase });
  }, 15_000);
  try {
    return await run();
  } finally {
    clearInterval(heartbeat);
  }
}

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
    return await withDispatchHeartbeat("renovate-dispatch", () =>
      dispatchRenovateBundle(input),
    );
  },
  async prepareIsolatedRenovateDispatch(
    input: Parameters<typeof prepareIsolatedRenovateDispatch>[0],
  ) {
    return await withDispatchHeartbeat("renovate-dispatch-admission", () =>
      prepareIsolatedRenovateDispatch(input),
    );
  },
  async finishIsolatedRenovateDispatch(
    input: Parameters<typeof finishIsolatedRenovateDispatch>[0],
    attempt: Parameters<typeof finishIsolatedRenovateDispatch>[1],
  ) {
    return await withDispatchHeartbeat("renovate-dispatch-publication", () =>
      finishIsolatedRenovateDispatch(
        input,
        attempt,
        undefined,
        Context.current().cancellationSignal,
      ),
    );
  },
  async loadRenovateProposalCanary(): Promise<RenovateBundleInput | undefined> {
    const store = createRenovateStore();
    const now = Date.now();
    const [snapshot, dispatch] = await Promise.all([
      store.readRanking(),
      store.readDispatch(),
    ]);
    if (
      snapshot === undefined ||
      now - Date.parse(snapshot.scannedAt) > RENOVATE_MAX_SCAN_AGE_MS
    ) {
      return undefined;
    }
    const candidates = candidatesForDispatch(snapshot, dispatch, now).slice(
      0,
      MAX_OFFERED_CANDIDATES,
    );
    const enrichment = await readLatestRenovateEnrichment(snapshot);
    return {
      candidates,
      rankedBaseSha: snapshot.baseSha,
      enrichmentByCandidate: Object.fromEntries(
        candidates.map(({ id }) => [id, enrichment[id] ?? []]),
      ),
    };
  },
};

async function collectAndSaveRanking(
  store: ReturnType<typeof createRenovateStore>,
  startedAt: Date,
) {
  try {
    const ranking = await rankRenovateUpdates(startedAt);
    await store.writeRanking(ranking);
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
