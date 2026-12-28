import {
  parseTrainGatesVerdict,
  TRAIN_GATES_STEP,
  type MergeTrainEviction,
  type MergeTrainOutcome,
  type MergeTrainWork,
  type TrainGatesVerdict,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { GitHubRead } from "#lib/git-spice/merge-stack.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";
import { readPrChangedFiles } from "./train-diagnostics.ts";
import { classifyTrainFailure } from "./train-failure.ts";
import type {
  TrainFailedStep,
  TrainFailureBatch,
  TrainFailureVerdict,
} from "./train-failure-types.ts";

/** Keeps the note well inside the 2000 characters a train reason may hold. */
const MAX_EVIDENCE_CHARS = 300;

export type TrainTriageIO = {
  readonly read: GitHubRead;
  readonly failedStepLogs?:
    | ((pipeline: WoodpeckerPipeline) => Promise<TrainFailedStep[] | null>)
    | undefined;
};

export type TrainTriage =
  | { readonly kind: "retry"; readonly reason: string }
  /** Carry on as usual, adding `note` to the failure reason. */
  | {
      readonly kind: "proceed";
      readonly note: string;
      readonly isolateBatchId?: string;
    };

async function readBatches(
  work: MergeTrainWork,
  read: GitHubRead,
): Promise<TrainFailureBatch[]> {
  const included = work.members.filter(
    (member) => member.status === "included",
  );
  // A single batch is never attributed, so its files are not worth reading.
  const attributable = included.length > 1;
  return Promise.all(
    included.map(async (batch) => ({
      batchId: batch.batchId,
      members: await Promise.all(
        batch.members.map(async (member) => ({
          pr: member.pr,
          files: attributable
            ? await readPrChangedFiles(member.pr, read)
            : null,
        })),
      ),
    })),
  );
}

async function classify(
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
  io: TrainTriageIO,
): Promise<TrainFailureVerdict | null> {
  if (io.failedStepLogs === undefined) return null;
  const steps = await io.failedStepLogs(pipeline);
  if (steps === null) return null;
  return classifyTrainFailure({
    steps,
    batches: await readBatches(work, io.read),
  });
}

/**
 * Read a failed pipeline's logs: retry a transient failure once per train, or
 * suggest a batch to verify separately. Nothing is evicted.
 */
export async function triageFailedTrain(
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
  io: TrainTriageIO,
): Promise<TrainTriage> {
  const verdict = await classify(work, pipeline, io);
  if (verdict?.kind === "culprit" || verdict?.kind === "split") {
    const evidence = verdict.evidence.slice(0, MAX_EVIDENCE_CHARS);
    const canHint =
      work.splitHintsEnabled === true &&
      work.incidentId === undefined &&
      work.members.filter((m) => m.status === "included").length >= 3;
    return {
      kind: "proceed",
      note:
        verdict.kind === "culprit"
          ? `. Likely culprit: #${String(verdict.pr)} (${evidence})`
          : `. Split suggestion: ${evidence}`,
      ...(canHint ? { isolateBatchId: verdict.batchId } : {}),
    };
  }
  const retry =
    verdict?.kind === "retry" &&
    work.flakeRetryEnabled !== false &&
    (work.flakeRetries ?? 0) < 1;
  return retry
    ? {
        kind: "retry",
        reason: `Merge Train CI #${String(pipeline.number)} failed only on transient errors or a time limit; running 1x automatic retry.`,
      }
    : { kind: "proceed", note: "" };
}

type EjectOutcome = Extract<MergeTrainOutcome, { kind: "eject" | "pending" }>;

/** One eviction per named batch; none when a named PR is not aboard. */
function evictionsFor(
  verdict: TrainGatesVerdict,
  included: MergeTrainWork["members"],
  trainId: string,
): MergeTrainEviction[] {
  const evicted = new Map<string, MergeTrainEviction>();
  for (const { pr, gate, error, fix } of verdict.culprits) {
    const batch = included.find(({ members }) =>
      members.some((member) => member.pr === pr),
    );
    if (batch === undefined) return [];
    if (evicted.has(batch.batchId)) continue;
    evicted.set(batch.batchId, {
      batchId: batch.batchId,
      pr,
      reason: `PR #${String(pr)} makes ${gate} fail in Merge Train ${trainId}: ${error}. Main and the PRs ahead of it pass. Restack onto main, then: ${fix}`,
    });
  }
  return [...evicted.values()];
}

/**
 * Take out only the pull requests the `train-gates` step proved guilty. Null
 * when it proved nothing, so the caller handles the failure as before.
 *
 * Only that step's verdict counts: it checked main alone, and the train with
 * and without each named member. Guesses from other logs never eject anyone.
 */
export async function ejectFromTrain(
  work: MergeTrainWork,
  found: { readonly pipeline: WoodpeckerPipeline; readonly url: string },
  failedStepLogs: TrainTriageIO["failedStepLogs"],
): Promise<EjectOutcome | null> {
  if (failedStepLogs === undefined || work.ejectEnabled !== true) return null;
  const { pipeline, url } = found;
  const gates = pipeline.workflows.find(
    ({ name }) => name === TRAIN_GATES_STEP,
  );
  const failed = pipeline.workflows.some(
    ({ state }) => state === "failure" || state === "error",
  );
  if (gates === undefined || !failed) return null;
  const included = work.members.filter(({ status }) => status === "included");
  if (["created", "pending", "running"].includes(gates.state)) {
    // A lone batch is guilty either way, so its result need not wait.
    if (included.length < 2) return null;
    return {
      kind: "pending",
      reason: `Merge Train CI #${String(pipeline.number)} failed; waiting for ${TRAIN_GATES_STEP} to name the PR before splitting the train.`,
      pipelineUrl: url,
    };
  }
  if (gates.state !== "failure") return null;
  const steps = await failedStepLogs({ ...pipeline, workflows: [gates] });
  const verdict = parseTrainGatesVerdict(
    steps?.map(({ log }) => log).join("\n") ?? "",
  );
  if (verdict === null || verdict.trainSha !== work.trainSha) return null;
  const evicted = evictionsFor(verdict, included, work.id);
  if (evicted.length === 0) return null;
  const names = verdict.culprits
    .map(({ pr, gate }) => `#${String(pr)} (${gate})`)
    .join(", ");
  const rest = included.length - evicted.length;
  return {
    kind: "eject",
    newBaseSha: work.baseSha,
    evicted,
    reason: `Merge Train CI #${String(pipeline.number)} failed because of ${names}.${rest === 0 ? "" : ` Re-assembling the other ${String(rest)} batch(es) without splitting.`}`,
    pipelineUrl: url,
  };
}
