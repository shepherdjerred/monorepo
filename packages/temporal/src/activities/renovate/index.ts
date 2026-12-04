import { Context } from "@temporalio/activity";
import { RENOVATE_MAX_SCAN_AGE_MS } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { safeHeartbeat } from "#activities/agent/agent-task-runtime.ts";
import { createStructuredLogger } from "#observability/logging.ts";
import type { BundleEnrichment } from "./bundle-choice.ts";
import { readOptionalBundleEnrichment } from "./bundle-enrichment.ts";
import type { RenovateBundleInput } from "./bundle.ts";
import {
  dispatchRenovateBundle,
  finishIsolatedRenovateDispatch,
  prepareIsolatedRenovateDispatch,
} from "./dispatch.ts";
import { candidatesForDispatch } from "./dispatch-state.ts";
import { rankRenovateUpdates } from "./ranking.ts";
import { createRenovateStore } from "./store.ts";

const log = createStructuredLogger("renovate.proposal");
// The Temporal Service defaults to a 2 MiB blob limit. The JSON budget leaves
// headroom for payload metadata and encoding. Optional notes use a smaller share.
const MAX_PROPOSAL_INPUT_BYTES = 2 * 1024 * 1024 - 64 * 1024;
const MAX_PROPOSAL_ENRICHMENT_BYTES = 128 * 1024;

function fitProposalEnrichment(
  candidates: RenovateBundleInput["candidates"],
  enrichment: BundleEnrichment,
  remainingBytes: number,
): BundleEnrichment {
  const selected = new Map<string, BundleEnrichment[string]>();
  for (const { id } of candidates) {
    const summaries = Object.hasOwn(enrichment, id)
      ? enrichment[id]
      : undefined;
    if (summaries === undefined || summaries.length === 0) continue;
    // The empty map's braces are already counted in the required payload.
    const bytes =
      Buffer.byteLength(JSON.stringify({ [id]: summaries })) -
      (selected.size === 0 ? 2 : 1);
    if (bytes > remainingBytes) continue;
    selected.set(id, summaries);
    remainingBytes -= bytes;
  }
  return Object.fromEntries(selected);
}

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
    // The proposal worker checks tools and pins on current main before it
    // limits the model offer. Keep every ranked candidate for those checks.
    const candidates = candidatesForDispatch(snapshot, dispatch, now);
    const input = {
      candidates,
      rankedBaseSha: snapshot.baseSha,
      enrichmentByCandidate: {},
    };
    const requiredBytes = Buffer.byteLength(JSON.stringify(input));
    if (requiredBytes > MAX_PROPOSAL_INPUT_BYTES) {
      throw new Error(
        `Renovate proposal candidate input is ${String(requiredBytes)} bytes and exceeds the ${String(MAX_PROPOSAL_INPUT_BYTES)}-byte Temporal payload budget.`,
      );
    }
    if (candidates.length === 0) return input;
    const enrichment = await readOptionalBundleEnrichment(snapshot, log);
    return {
      ...input,
      enrichmentByCandidate: fitProposalEnrichment(
        candidates,
        enrichment,
        Math.min(
          MAX_PROPOSAL_ENRICHMENT_BYTES,
          MAX_PROPOSAL_INPUT_BYTES - requiredBytes,
        ),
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
