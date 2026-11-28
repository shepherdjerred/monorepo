import { patched } from "@temporalio/workflow";
import type {
  MediaAttemptOperation,
  MediaFileActivities,
  MediaWorkflowResult,
} from "@shepherdjerred/media/automation";
import { stageOrdinaryMedia } from "#workflows/media/ordinary-staging.ts";
import { stageSeriesPackMembers } from "#workflows/media/series-pack/staging.ts";
import {
  upgradeOverlapStagingOption,
  verifyBeforeReplacement,
} from "./overlap.ts";

type Staged =
  | { ready: true; boundedSeriesPack: boolean; upgradeOverlap: boolean }
  | { ready: false; failure: MediaWorkflowResult };

export async function stageAcquisition(
  input: MediaAttemptOperation,
  seriesPack: boolean,
  inspect: MediaFileActivities["inspectAndStageMedia"],
): Promise<Staged> {
  const boundedSeriesPack = seriesPack && patched("series-pack-staging-v1");
  const stagingOption = upgradeOverlapStagingOption();
  const stagingInput = { ...input, ...stagingOption };
  const staged = boundedSeriesPack
    ? await stageSeriesPackMembers(stagingInput)
    : seriesPack || !patched("ordinary-media-staging-batches-v1")
      ? await inspect(stagingInput)
      : await stageOrdinaryMedia(stagingInput, inspect);
  if (staged.status !== "staged")
    return {
      ready: false,
      failure: {
        status: "blocked",
        ...(staged.reason === undefined ? {} : { reason: staged.reason }),
      },
    };
  if (staged.upgradeOverlap === true) {
    if (stagingOption.verifyUpgradeBeforeReplaceV1 !== true)
      throw new Error("Staged upgrade requires its overlap workflow protocol");
    const verification = await verifyBeforeReplacement({
      operationId: input.operationId,
      attemptId: input.attemptId,
      kind: seriesPack ? "series-pack" : "ordinary",
    });
    if (verification.status !== "verified")
      return { ready: false, failure: verification };
  }
  return {
    ready: true,
    boundedSeriesPack,
    upgradeOverlap: staged.upgradeOverlap === true,
  };
}
