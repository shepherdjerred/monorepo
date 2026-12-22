import { isRenovatePullRequest } from "@shepherdjerred/ops-clients/renovate.ts";
import {
  MergeListSchema,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import { temporalOwnerWakeupEnabled } from "#config/owner-wakeups.ts";
import type { FetchLike, HttpTarget } from "./delivery-sync-http.ts";
import {
  enqueuePrOwnerWakeup,
  type EnqueuePrOwnerWakeupResult,
} from "./owner-wakeups-enqueue.ts";
import type {
  OpenPrWakeupCandidate,
  OpenPrWakeupSnapshot,
} from "./owner-wakeups-github.ts";

export const DEFAULT_READY_UNQUEUED_MINUTES = 30;
export const DEFAULT_WAKEUP_REPO_OWNER = "shepherdjerred";
export const DEFAULT_WAKEUP_REPO_NAME = "monorepo";

export type OwnerWakeupSyncSummary = {
  readonly enabled: boolean;
  readonly mergeNeedsActionEnqueued: number;
  readonly readyUnqueuedEnqueued: number;
  readonly deduplicated: number;
  readonly suppressed: number;
  readonly noOwner: number;
  readonly warnings: readonly string[];
};

export type DeliverySyncWakeupOptions = {
  readonly mergeHubApiUrl?: string | undefined;
  readonly mergeHubToken?: string | undefined;
  readonly fetchOpenPrSnapshot?:
    | (() => Promise<OpenPrWakeupSnapshot | null>)
    | undefined;
  readonly ownerWakeupEnabled?: boolean | undefined;
  readonly now?: Date | undefined;
};

export type ReconcileOwnerWakeupsOptions = {
  readonly agentsTarget: HttpTarget;
  readonly mergeHubTarget?: HttpTarget | undefined;
  readonly fetchOpenPrSnapshot?:
    | (() => Promise<OpenPrWakeupSnapshot | null>)
    | undefined;
  readonly owner?: string | undefined;
  readonly repo?: string | undefined;
  readonly now?: Date | undefined;
  readonly ownerWakeupEnabled?: boolean | undefined;
  readonly readyUnqueuedMinAgeMinutes?: number | undefined;
};

function mergeNeedsActionMessage(
  batchId: string,
  attempt: number,
  prNumber: number,
  reason: string | null,
): string {
  const summary = (reason ?? "Merge check requires owner attention")
    .trim()
    .slice(0, 220);
  return `Merge batch ${batchId} (attempt ${String(attempt)}) for PR #${String(prNumber)} needs action: ${summary}. Fix and run \`toolkit merge retry ${batchId} --expected-attempt ${String(attempt)}\`.`;
}

function readyUnqueuedMessage(
  prNumber: number,
  untouchedMinutes: number,
): string {
  return `PR #${String(prNumber)} is ready (ci/code-review + ci/merge-conflict green, untouched ${String(untouchedMinutes)}m) and not in Hub Merge Queue. Run \`toolkit pr land ${String(prNumber)} --json\` if authorized.`;
}

async function fetchHubMergeBatches(
  target: HttpTarget,
): Promise<readonly MergeStatus[]> {
  const base = target.baseUrl.replace(/\/+$/u, "");
  const response = await target.fetch(`${base}/api/merge/internal/v1/batches`, {
    method: "GET",
    headers: {
      authorization: `Bearer ${target.token}`,
      accept: "application/json",
    },
    ...(target.signal === undefined ? {} : { signal: target.signal }),
  });
  if (!response.ok) {
    throw new Error(
      `Hub Merge batches GET returned HTTP ${String(response.status)}`,
    );
  }
  return MergeListSchema.parse(await response.json()).items;
}

function needsActionTargets(batch: MergeStatus) {
  if (batch.affectedPr !== undefined) {
    const affected = batch.members.find(
      (member) => member.pr === batch.affectedPr,
    );
    if (affected !== undefined) return [affected];
  }
  return batch.members;
}

type WakeupCounts = {
  mergeNeedsActionEnqueued: number;
  readyUnqueuedEnqueued: number;
  deduplicated: number;
  suppressed: number;
  noOwner: number;
};

function tallyResult(
  counts: WakeupCounts,
  kind: "merge-needs-action" | "pr-ready-unqueued",
  result: EnqueuePrOwnerWakeupResult,
): void {
  switch (result.outcome) {
    case "enqueued": {
      if (kind === "merge-needs-action") counts.mergeNeedsActionEnqueued += 1;
      else counts.readyUnqueuedEnqueued += 1;
      return;
    }
    case "deduplicated": {
      counts.deduplicated += 1;
      return;
    }
    case "suppressed": {
      counts.suppressed += 1;
      return;
    }
    case "no-owner": {
      counts.noOwner += 1;
      return;
    }
    case "disabled": {
      return;
    }
  }
}

async function enqueueBatchMemberWakeup(params: {
  readonly batch: MergeStatus;
  readonly pr: number;
  readonly headSha: string;
  readonly agentsTarget: HttpTarget;
  readonly owner: string;
  readonly repo: string;
  readonly counts: WakeupCounts;
  readonly warnings: string[];
}): Promise<void> {
  const { batch } = params;
  try {
    const result = await enqueuePrOwnerWakeup({
      agentsTarget: params.agentsTarget,
      owner: params.owner,
      repo: params.repo,
      prNumber: params.pr,
      eventKind: "merge-needs-action",
      headSha: params.headSha,
      baseSha: `${batch.id}:a${String(batch.attempt)}`,
      message: mergeNeedsActionMessage(
        batch.id,
        batch.attempt,
        params.pr,
        batch.reason,
      ),
      metadata: {
        batchId: batch.id,
        attempt: batch.attempt,
        reason: batch.reason,
        ...(batch.pipelineUrl === undefined
          ? {}
          : { pipelineUrl: batch.pipelineUrl }),
        ...(batch.trainId === undefined ? {} : { trainId: batch.trainId }),
      },
      ownerWakeupEnabled: true,
    });
    tallyResult(params.counts, "merge-needs-action", result);
  } catch (error: unknown) {
    params.warnings.push(
      `Failed merge-needs-action wakeup for ${batch.id} PR #${String(params.pr)}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function processMergeNeedsActionBatches(params: {
  readonly batches: readonly MergeStatus[];
  readonly agentsTarget: HttpTarget;
  readonly owner: string;
  readonly repo: string;
  readonly counts: WakeupCounts;
  readonly warnings: string[];
}): Promise<void> {
  const needsAction = params.batches.filter(
    (batch) => batch.state === "needs-action" && !batch.terminal,
  );
  for (const batch of needsAction) {
    for (const member of needsActionTargets(batch)) {
      await enqueueBatchMemberWakeup({
        batch,
        pr: member.pr,
        headSha: member.headSha,
        agentsTarget: params.agentsTarget,
        owner: params.owner,
        repo: params.repo,
        counts: params.counts,
        warnings: params.warnings,
      });
    }
  }
}

function untouchedMinutesForReadyPr(
  pr: OpenPrWakeupCandidate,
  activeQueuedPrs: ReadonlySet<number>,
  nowMs: number,
  minAgeMs: number,
): number | null {
  if (pr.isDraft || pr.mergeable !== "MERGEABLE") return null;
  if (!pr.codeReviewSuccess || !pr.mergeConflictSuccess) return null;
  if (activeQueuedPrs.has(pr.number)) return null;
  if (
    isRenovatePullRequest({
      branch: pr.headRefName,
      authorLogin: pr.authorLogin ?? undefined,
    })
  ) {
    return null;
  }
  const updatedMs = Date.parse(pr.updatedAt);
  if (!Number.isFinite(updatedMs)) return null;
  const ageMs = nowMs - updatedMs;
  return ageMs > minAgeMs ? Math.floor(ageMs / 60_000) : null;
}

async function processReadyUnqueuedPrs(params: {
  readonly snapshot: OpenPrWakeupSnapshot;
  readonly activeQueuedPrs: ReadonlySet<number>;
  readonly agentsTarget: HttpTarget;
  readonly owner: string;
  readonly repo: string;
  readonly nowMs: number;
  readonly minAgeMs: number;
  readonly counts: WakeupCounts;
  readonly warnings: string[];
}): Promise<void> {
  for (const pr of params.snapshot.pullRequests) {
    const untouchedMinutes = untouchedMinutesForReadyPr(
      pr,
      params.activeQueuedPrs,
      params.nowMs,
      params.minAgeMs,
    );
    if (untouchedMinutes === null) continue;
    try {
      const result = await enqueuePrOwnerWakeup({
        agentsTarget: params.agentsTarget,
        owner: params.owner,
        repo: params.repo,
        prNumber: pr.number,
        eventKind: "pr-ready-unqueued",
        headSha: pr.headSha,
        baseSha: params.snapshot.mainSha,
        message: readyUnqueuedMessage(pr.number, untouchedMinutes),
        metadata: {
          title: pr.title,
          url: pr.url,
          branch: pr.headRefName,
          updatedAt: pr.updatedAt,
          untouchedMinutes,
        },
        ownerWakeupEnabled: true,
      });
      tallyResult(params.counts, "pr-ready-unqueued", result);
    } catch (error: unknown) {
      params.warnings.push(
        `Failed pr-ready-unqueued wakeup for PR #${String(pr.number)}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

function collectActiveQueuedPrs(batches: readonly MergeStatus[]): Set<number> {
  const active = new Set<number>();
  for (const batch of batches) {
    if (batch.terminal) continue;
    for (const member of batch.members) active.add(member.pr);
  }
  return active;
}

async function loadBatchesSafely(
  mergeHubTarget: HttpTarget | undefined,
  warnings: string[],
): Promise<readonly MergeStatus[] | null> {
  if (mergeHubTarget === undefined) return null;
  try {
    return await fetchHubMergeBatches(mergeHubTarget);
  } catch (error: unknown) {
    warnings.push(
      `Could not inspect Hub Merge queue for owner wakeups: ${error instanceof Error ? error.message : String(error)}`,
    );
    return null;
  }
}

/**
 * Bounded helper invoked inside `agent-delivery-sync` to emit deduplicated
 * owner wakeups for Hub Merge `needs-action` batches and ready unqueued PRs.
 */
export async function reconcileOwnerWakeups(
  options: ReconcileOwnerWakeupsOptions,
): Promise<OwnerWakeupSyncSummary> {
  const enabled =
    options.ownerWakeupEnabled ?? (await temporalOwnerWakeupEnabled());
  const counts: WakeupCounts = {
    mergeNeedsActionEnqueued: 0,
    readyUnqueuedEnqueued: 0,
    deduplicated: 0,
    suppressed: 0,
    noOwner: 0,
  };
  const warnings: string[] = [];

  if (!enabled) {
    return { enabled: false, ...counts, warnings };
  }

  const owner = options.owner ?? DEFAULT_WAKEUP_REPO_OWNER;
  const repo = options.repo ?? DEFAULT_WAKEUP_REPO_NAME;
  const nowMs = (options.now ?? new Date()).getTime();
  const minAgeMs =
    (options.readyUnqueuedMinAgeMinutes ?? DEFAULT_READY_UNQUEUED_MINUTES) *
    60_000;

  const batches = await loadBatchesSafely(options.mergeHubTarget, warnings);
  if (batches === null) {
    return { enabled: true, ...counts, warnings };
  }

  await processMergeNeedsActionBatches({
    batches,
    agentsTarget: options.agentsTarget,
    owner,
    repo,
    counts,
    warnings,
  });

  if (options.fetchOpenPrSnapshot !== undefined) {
    try {
      const snapshot = await options.fetchOpenPrSnapshot();
      if (snapshot !== null) {
        await processReadyUnqueuedPrs({
          snapshot,
          activeQueuedPrs: collectActiveQueuedPrs(batches),
          agentsTarget: options.agentsTarget,
          owner,
          repo,
          nowMs,
          minAgeMs,
          counts,
          warnings,
        });
      }
    } catch (error: unknown) {
      warnings.push(
        `Could not inspect GitHub PRs for ready-unqueued owner wakeups: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return { enabled: true, ...counts, warnings };
}

/** Runs owner wakeup reconciliation when Hub Merge or GitHub snapshot options are supplied. */
export async function reconcileDeliverySyncOwnerWakeups(
  agentsTarget: HttpTarget,
  doFetch: FetchLike,
  options: DeliverySyncWakeupOptions & {
    readonly signal?: AbortSignal | undefined;
  },
): Promise<OwnerWakeupSyncSummary | undefined> {
  const mergeHubTarget: HttpTarget | undefined =
    options.mergeHubApiUrl !== undefined && options.mergeHubToken !== undefined
      ? {
          baseUrl: options.mergeHubApiUrl,
          token: options.mergeHubToken,
          fetch: doFetch,
          signal: options.signal,
        }
      : undefined;
  if (
    mergeHubTarget === undefined &&
    options.fetchOpenPrSnapshot === undefined
  ) {
    return undefined;
  }
  return reconcileOwnerWakeups({
    agentsTarget,
    mergeHubTarget,
    fetchOpenPrSnapshot: options.fetchOpenPrSnapshot,
    ownerWakeupEnabled: options.ownerWakeupEnabled,
    now: options.now,
  });
}
