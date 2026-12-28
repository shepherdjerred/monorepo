import {
  MERGE_REPAIR_HINT_TTL_SECONDS,
  MergeOwnerListSchema,
  isRepairCandidate,
  type MergeOwnerList,
  type MergeRepairHint,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import { z } from "zod";
import type { HttpTarget } from "./delivery-sync-http.ts";
import {
  hasPassingPrChecks,
  type OpenPrWakeupSnapshot,
} from "./owner-wakeups-github.ts";

// Validate optional advice separately so malformed hints cannot silence other wakeups.
const OwnerQueueSchema = MergeOwnerListSchema.extend({
  repairHints: z.unknown().optional(),
});

async function fetchHubMergeBatches(
  target: HttpTarget,
  warnings: string[],
): Promise<MergeOwnerList> {
  const base = target.baseUrl.replace(/\/+$/u, "");
  const response = await target.fetch(
    `${base}/api/merge/internal/v1/batches?repairHints=true`,
    {
      method: "GET",
      headers: {
        authorization: `Bearer ${target.token}`,
        accept: "application/json",
      },
      ...(target.signal === undefined ? {} : { signal: target.signal }),
    },
  );
  if (!response.ok) {
    throw new Error(
      `Hub Merge batches GET returned HTTP ${String(response.status)}`,
    );
  }
  const { repairHints, ...queue } = OwnerQueueSchema.parse(
    await response.json(),
  );
  const hints = MergeOwnerListSchema.shape.repairHints.safeParse(repairHints);
  if (!hints.success) {
    warnings.push(
      "Hub returned invalid repair hints. Skipping early investigation.",
    );
    return queue;
  }
  return { ...queue, repairHints: hints.data };
}

export async function loadBatchesSafely(
  mergeHubTarget: HttpTarget | undefined,
  warnings: string[],
): Promise<MergeOwnerList | null> {
  if (mergeHubTarget === undefined) return null;
  try {
    return await fetchHubMergeBatches(mergeHubTarget, warnings);
  } catch (error: unknown) {
    warnings.push(
      `Could not inspect Hub Merge queue for owner wakeups: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

function matchesQueuedBatch(
  batch: MergeStatus,
  hint: MergeRepairHint,
): boolean {
  const [member] = batch.members;
  return (
    batch.id === hint.batchId &&
    batch.attempt === hint.attempt &&
    batch.trainId === hint.trainId &&
    isRepairCandidate(batch) &&
    member?.pr === hint.pr &&
    member.headSha === hint.headSha
  );
}

function investigationMessage(hint: MergeRepairHint): string {
  return `CI is still isolating a failure in ${hint.parentTrainId} pipeline #${String(hint.pipeline)}. PR #${String(hint.pr)} at ${hint.headSha.slice(0, 10)} (${hint.batchId}, attempt ${String(hint.attempt)}) is a possible cause. Investigate only. Check the diagnostics and reproduce on the owning machine. Prepare a local fix if confirmed. Do not push, cancel or retry until CI confirms the failure and you recheck the current PR head and batch state.`;
}

/** A later split can change the train but must not wake the same owner twice. */
export function* repairAdvisories(
  queue: MergeOwnerList,
  snapshot: OpenPrWakeupSnapshot,
  now?: Date,
) {
  const seen = new Set<string>();
  for (const hint of queue.repairHints ?? []) {
    if (!queue.items.some((batch) => matchesQueuedBatch(batch, hint))) continue;
    const pr = snapshot.pullRequests.find((item) => item.number === hint.pr);
    if (
      pr === undefined ||
      pr.headSha !== hint.headSha ||
      pr.baseRefName !== "main" ||
      !pr.authorIsUser ||
      !hasPassingPrChecks(pr)
    )
      continue;

    const ageMs = (now?.getTime() ?? Date.now()) - Date.parse(hint.failedAt);
    const ttlSeconds = MERGE_REPAIR_HINT_TTL_SECONDS - Math.ceil(ageMs / 1000);
    // The Agents API requires at least one minute. Never extend stale advice.
    if (!Number.isFinite(ageMs) || ageMs < 0 || ttlSeconds < 60) continue;
    const baseSha = `${hint.batchId}:a${String(hint.attempt)}:investigate`;
    if (seen.has(baseSha)) continue;
    seen.add(baseSha);
    yield {
      prNumber: hint.pr,
      headSha: hint.headSha,
      baseSha,
      ttlSeconds: Math.min(300, ttlSeconds),
      message: investigationMessage(hint),
      metadata: {
        advisory: true,
        batchId: hint.batchId,
        attempt: hint.attempt,
        trainId: hint.trainId,
        parentTrainId: hint.parentTrainId,
        pipeline: hint.pipeline,
      },
    };
  }
}
