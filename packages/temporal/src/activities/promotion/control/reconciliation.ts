import { z } from "zod/v4";
import type { PromotionState } from "#shared/promotion/model.ts";
import type { PromotionStore } from "#activities/promotion/store.ts";

const FOLLOW_UP_INTERVAL_MS = 86_400_000;
const Probe = z.object({
  attempts: z.number().int().min(0).max(2),
  lastBatchId: z.string().nullable(),
  lastProbeAt: z.iso.datetime().optional(),
});
const key = (occurrence: string) =>
  `reconciliation/${encodeURIComponent(occurrence)}.json`;

/** Allow two prompt read-backs, then one per day until the original effect settles. */
export async function reserveReconciliation(
  store: PromotionStore,
  state: PromotionState,
  batchId: string,
  now = Date.now(),
) {
  const pending = state.attempts.filter((a) => a.status === "uncertain");
  if (pending.length !== 1 || state.paused) return false;
  const original = pending[0];
  if (original === undefined) throw new Error("Uncertain attempt disappeared");
  for (let retry = 0; retry < 5; retry++) {
    const old = await store.read(key(original.occurrenceId), Probe);
    if (old?.value.lastBatchId === batchId) return true;
    const attempts = old?.value.attempts ?? 0;
    const last = old?.value.lastProbeAt ?? original.attemptedAt;
    if (attempts >= 2 && now < Date.parse(last) + FOLLOW_UP_INTERVAL_MS)
      return false;
    if (
      await store.put(
        key(original.occurrenceId),
        {
          attempts: Math.min(2, attempts + 1),
          lastBatchId: batchId,
          lastProbeAt: new Date(now).toISOString(),
        },
        old?.etag,
      )
    )
      return true;
  }
  throw new Error("Concurrent reconciliation reservation did not settle");
}

export async function resetReconciliation(
  store: PromotionStore,
  state: PromotionState,
) {
  for (const attempt of state.attempts.filter(
    (a) => a.status === "uncertain",
  )) {
    const old = await store.read(key(attempt.occurrenceId), Probe);
    if (
      old !== undefined &&
      !(await store.put(
        key(attempt.occurrenceId),
        { attempts: 0, lastBatchId: null },
        old.etag,
      ))
    )
      throw new Error("Concurrent reconciliation reset");
  }
}
