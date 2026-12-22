import type { HttpTarget } from "#activities/ops/agents/delivery-sync-http.ts";
import { notifyConflictTransitionWakeup } from "#activities/ops/agents/owner-wakeups-enqueue.ts";
import { prMergeConflictCheckTotal } from "#observability/metrics.ts";
import type {
  CommitStatus,
  CommitStatusState,
  CommitStatusWrite,
  ConflictCheckClient,
} from "./client.ts";

const STATUS_CONTEXT = "ci/merge-conflict";

function statusMatches(
  current: CommitStatus | null,
  desired: CommitStatusWrite,
): boolean {
  return (
    current?.state === desired.state &&
    current.description === desired.description &&
    current.target_url === (desired.target_url ?? null)
  );
}

async function ensureCommitStatus(
  client: ConflictCheckClient,
  desired: CommitStatusWrite,
): Promise<{
  publication: "posted" | "already-current";
  previousState: string | null;
}> {
  const current = await client.readCommitStatus(desired);
  const previousState = current?.state ?? null;
  if (statusMatches(current, desired)) {
    return { publication: "already-current", previousState };
  }
  try {
    await client.createCommitStatus(desired);
    return { publication: "posted", previousState };
  } catch (error: unknown) {
    if (
      error instanceof Error &&
      "status" in error &&
      error.status === 422 &&
      statusMatches(await client.readCommitStatus(desired), desired)
    ) {
      return { publication: "already-current", previousState };
    }
    throw error;
  }
}

export async function publishPrConflictStatus(params: {
  readonly prNumber: number;
  readonly headSha: string;
  readonly client: ConflictCheckClient;
  readonly owner: string;
  readonly repo: string;
  readonly trigger: "main" | "pr";
  readonly targetUrl: string | undefined;
  readonly mainSha: string | undefined;
  readonly mergeBase: string;
  readonly hasConflict: boolean;
  readonly conflictPaths: readonly string[];
  readonly agentsTarget: HttpTarget | null;
  readonly ownerWakeupEnabled: boolean;
  readonly onLog: (
    level: "info" | "warning",
    msg: string,
    fields: Record<string, unknown>,
  ) => void;
}): Promise<void> {
  const state: CommitStatusState = params.hasConflict ? "failure" : "success";
  const description = params.hasConflict
    ? `Conflicts with main in ${String(params.conflictPaths.length)} file(s)`
    : "Clean merge with main";
  const { publication, previousState } = await ensureCommitStatus(
    params.client,
    {
      owner: params.owner,
      repo: params.repo,
      sha: params.headSha,
      context: STATUS_CONTEXT,
      state,
      description: description.slice(0, 140),
      ...(params.targetUrl === undefined
        ? {}
        : { target_url: params.targetUrl }),
    },
  );
  if (
    publication === "posted" &&
    previousState === "success" &&
    params.hasConflict
  ) {
    await notifyConflictTransitionWakeup({
      agentsTarget: params.agentsTarget,
      ownerWakeupEnabled: params.ownerWakeupEnabled,
      owner: params.owner,
      repo: params.repo,
      prNumber: params.prNumber,
      headSha: params.headSha,
      baseSha: params.mainSha ?? params.mergeBase,
      conflictPaths: params.conflictPaths,
      trigger: params.trigger,
      onLog: params.onLog,
    });
  }
  prMergeConflictCheckTotal.inc({ trigger: params.trigger, result: state });
  params.onLog(
    "info",
    publication === "posted"
      ? "posted ci/merge-conflict status"
      : "ci/merge-conflict status already current",
    {
      prNumber: params.prNumber,
      headSha: params.headSha,
      state,
      conflictPathCount: params.conflictPaths.length,
    },
  );
}
