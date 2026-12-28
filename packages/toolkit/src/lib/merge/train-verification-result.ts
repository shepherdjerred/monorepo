import type {
  MergeTrainOutcome,
  MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";
import { pipelineCiWindow, pipelinePassed } from "./train-verify.ts";

export function successfulTrainVerification(
  work: MergeTrainWork,
  found: { pipeline: WoodpeckerPipeline; url: string },
  currentMain: string,
  siblingLanded: boolean,
): MergeTrainOutcome | null {
  const { pipeline, url } = found;
  if (!pipelinePassed(pipeline)) return null;

  const ci = pipelineCiWindow(pipeline);
  if (!siblingLanded) return { kind: "verified", pipelineUrl: url, ci };

  return {
    kind: "stale-base",
    newBaseSha: currentMain,
    ...(work.evidenceEnabled === true
      ? { stalePass: { pipelineUrl: url, ci } }
      : {}),
    reason: `Merge Train CI #${String(pipeline.number)} passed, but another train landed first; re-assembling onto ${currentMain.slice(0, 10)}.`,
  };
}
