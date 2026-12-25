import type { MergeTrainWork } from "@shepherdjerred/ops-model/merge-train.ts";
import type { GitHubRead } from "#lib/git-spice/merge-stack.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";
import { readPrChangedFiles } from "./train-diagnostics.ts";
import {
  classifyTrainFailure,
  type TrainFailedStep,
  type TrainFailureBatch,
  type TrainFailureVerdict,
} from "./train-failure.ts";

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
  | { readonly kind: "proceed"; readonly note: string };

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
 * name the likely culprit for whoever reads the bisect. Nothing is evicted.
 */
export async function triageFailedTrain(
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
  io: TrainTriageIO,
): Promise<TrainTriage> {
  const verdict = await classify(work, pipeline, io);
  if (verdict?.kind === "culprit") {
    const evidence = verdict.evidence.slice(0, MAX_EVIDENCE_CHARS);
    return {
      kind: "proceed",
      note: `. Likely culprit: #${String(verdict.pr)} (${evidence})`,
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
