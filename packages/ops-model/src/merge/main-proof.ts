import type {
  MergeMainCoverageTarget,
  MergeMainPipeline,
  MergeOutcome,
  MergeStatus,
} from "./index.ts";
import type {
  MergeTrainEvidence,
  MergeTrainOutcome,
  MergeTrainStatus,
  MergeTrainWork,
} from "./train.ts";

export type MainTimings = Pick<MergeTrainEvidence, "mainWorkflows">;

/** Checks if `ancestorSha` is in `descendantSha`'s history on `main` (fails closed). */
export type AncestorChecker = (
  ancestorSha: string,
  descendantSha: string,
  signal: AbortSignal,
) => Promise<boolean>;

export type StaleMainCandidate = {
  readonly id: string;
  readonly tip: string;
  readonly failedPipelineId: number | undefined;
};

type MainRunSummary = {
  readonly number: number;
  readonly url: string;
  readonly status: string;
  readonly finishedAt?: string | undefined;
};

type MainRunDetail = {
  readonly startedAt?: string | undefined;
  readonly workflows: readonly {
    readonly name: string;
    readonly state: string;
    readonly startedAt?: string | undefined;
    readonly finishedAt?: string | undefined;
  }[];
};

const IN_PROGRESS_STATUSES = new Set([
  "created",
  "blocked",
  "pending",
  "running",
]);
const INTERRUPTED_STATUSES = new Set(["killed", "canceled", "skipped"]);

type FailedMergedRow = {
  readonly id: string;
  readonly state: string;
  readonly needsAction: boolean;
  readonly mainPipeline?:
    | {
        readonly status: string;
        readonly id?: number | undefined;
      }
    | undefined;
};

function collectStaleCandidates<T extends FailedMergedRow>(
  rows: readonly T[],
  tipOf: (row: T) => string | undefined,
): StaleMainCandidate[] {
  const candidates: StaleMainCandidate[] = [];
  for (const row of rows) {
    if (
      row.state !== "merged" ||
      !row.needsAction ||
      row.mainPipeline?.status !== "failed"
    ) {
      continue;
    }
    const tip = tipOf(row);
    if (tip !== undefined) {
      candidates.push({
        id: row.id,
        tip,
        failedPipelineId: row.mainPipeline.id,
      });
    }
  }
  return candidates;
}

function collectStaleBatchCandidates(
  batches: readonly MergeStatus[],
): StaleMainCandidate[] {
  return collectStaleCandidates(batches, (batch) => batch.commits.at(-1));
}

function collectStaleTrainCandidates(
  trains: readonly MergeTrainStatus[],
): StaleMainCandidate[] {
  return collectStaleCandidates(trains, (train) =>
    train.members
      .filter((member) => member.status === "landed")
      .flatMap((member) => member.landedCommits)
      .at(-1),
  );
}

function asCoveredByLaterMain(
  failed: MergeMainPipeline & MainTimings,
  coveredBy: MergeMainCoverageTarget,
): MergeMainPipeline & MainTimings {
  return {
    ...failed,
    status: "covered-by-later-main",
    reason:
      `Covered by later green main pipeline #${String(coveredBy.id)} (was: ${failed.reason})`.slice(
        0,
        2000,
      ),
    coveredBy,
  };
}

function verdict<T extends MainRunSummary>(
  runs: readonly T[],
  newer: number,
  expired: boolean,
): Pick<MergeMainPipeline, "status" | "reason"> & { selected?: T } {
  const active = runs.some((run) => IN_PROGRESS_STATUSES.has(run.status));
  if (active || runs.length === 0) {
    return {
      status: expired ? "missing" : "pending",
      reason: expired
        ? "No complete main CI proof within four hours of landing"
        : active
          ? "Exact main push in progress"
          : "Waiting for the exact main push",
    };
  }
  const complete = runs.filter((run) => !INTERRUPTED_STATUSES.has(run.status));
  const selected = complete[0] ?? runs.at(-1);
  if (selected === undefined) throw new Error("Missing exact pipeline");
  if (complete.length > 1) {
    return {
      status: "ambiguous",
      reason:
        "Competing exact main push verdicts. Inspect all publication attempts.",
    };
  }
  if (complete.length === 0 && newer > selected.number) {
    return {
      status: "superseded",
      selected,
      reason:
        "Exact push interrupted with a later main push present. Verify coverage in Delivery.",
    };
  }
  if (selected.status !== "success" || selected.finishedAt === undefined) {
    return {
      status: "failed",
      selected,
      reason:
        "Exact main push did not finish successfully (" + selected.status + ")",
    };
  }
  return {
    status: "success",
    selected,
    reason: "Exact main push completed verification and Delivery registration",
  };
}

function duplicateStarted(detail: MainRunDetail): boolean {
  return (
    detail.startedAt !== undefined ||
    detail.workflows.some(
      (workflow) =>
        workflow.startedAt !== undefined || workflow.state === "success",
    )
  );
}

function extractMainWorkflows(
  detail: MainRunDetail,
): NonNullable<MainTimings["mainWorkflows"]> {
  return detail.workflows
    .filter(({ name }) => name === "verify" || name === "delivery-publish")
    .map(({ name, state, startedAt, finishedAt }) => ({
      name,
      state,
      ...(startedAt === undefined ? {} : { startedAt }),
      ...(finishedAt === undefined ? {} : { finishedAt }),
    }));
}

function missingLanding(work: MergeTrainWork): MergeTrainOutcome {
  // Settles a train an older Hub left waiting for a main proof that cannot exist.
  return {
    kind: "landed",
    reason: "No batch from this train landed on main.",
    memberResults: work.members.map((member) => ({
      batchId: member.batchId,
      status:
        member.status === "landed" || member.status === "needs_action"
          ? member.status
          : "aborted",
      commits: member.landedCommits,
      githubRequestId: member.githubRequestId,
      ...(member.reason === undefined ? {} : { reason: member.reason }),
    })),
  };
}

function buildLandedTrainOutcome(
  landedMembers: MergeTrainWork["members"],
  proof: MergeOutcome,
  mainWorkflows: MainTimings["mainWorkflows"],
  evidenceEnabled?: boolean,
): MergeTrainOutcome {
  const memberResults = landedMembers.map((member) => ({
    batchId: member.batchId,
    status: "landed" as const,
    commits: member.landedCommits,
    githubRequestId: member.githubRequestId,
  }));
  if (proof.kind === "merged" && proof.mainPipeline !== undefined) {
    return {
      kind: "merged",
      memberResults,
      mainPipeline: proof.mainPipeline,
      ...(mainWorkflows !== undefined && evidenceEnabled === true
        ? { mainWorkflows }
        : {}),
    };
  }
  return {
    kind: "landed",
    reason:
      proof.kind === "landed"
        ? proof.reason
        : "Waiting for main CI proof on landed Merge Train tip.",
    memberResults,
    ...(proof.kind === "landed" && proof.mainPipeline !== undefined
      ? { mainPipeline: proof.mainPipeline }
      : {}),
  };
}

export const mergeMainProof = {
  collectStaleBatchCandidates,
  collectStaleTrainCandidates,
  asCoveredByLaterMain,
  verdict,
  duplicateStarted,
  extractMainWorkflows,
  missingLanding,
  buildLandedTrainOutcome,
} as const;
