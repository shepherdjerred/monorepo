import type {
  MediaNetworkActivities,
  MediaFileActivities,
} from "@shepherdjerred/media/automation";
import type {
  createMediaNetworkRuntime,
  createMediaFileRuntime,
} from "@shepherdjerred/media/automation/network";
import { mediaNetworkCall } from "./watch-execution.ts";
import { mediaExecutionCall } from "./execution.ts";
import { createSeriesPackStagingWorkerActivitiesV1 } from "./series-pack/staging.ts";
import { createSeriesPackPublicationWorkerActivitiesV1 } from "./series-pack/publication.ts";
import { ApplicationFailure } from "@temporalio/activity";
import { CancelledFailure } from "@temporalio/common";

/** Local invocation expiry is retryable; a new Activity still reacquires every real guard. */
function retryPublicationExpiry<T extends { status: string; reason?: string }>(
  result: T,
): T {
  if (
    result.reason === "publication_authority_expired" &&
    ["blocked", "protected"].includes(result.status)
  )
    throw ApplicationFailure.create({
      message: "Media publication invocation expired",
      type: "MediaPublicationInvocationExpired",
    });
  return result;
}

type AcquisitionFileRuntime = Pick<
  Awaited<ReturnType<typeof createMediaFileRuntime>>,
  "acquisition"
>;
type FilePublicationExecution = Parameters<
  AcquisitionFileRuntime["acquisition"]["promoteMediaFiles"]
>[1];

function callUpgradeFiles<T extends { status: string; reason?: string }>(
  load: () => Promise<AcquisitionFileRuntime>,
  phase: string,
  work: (
    acquisition: AcquisitionFileRuntime["acquisition"],
    execution: FilePublicationExecution,
  ) => Promise<T>,
) {
  return mediaExecutionCall(async (sdk) => {
    const { acquisition } = await load();
    if (sdk.signal.aborted)
      throw new CancelledFailure("Media Activity cancelled");
    return retryPublicationExpiry(
      await work(acquisition, {
        signal: sdk.signal,
        checkpoint: () => sdk.checkpoint(phase),
      }),
    );
  });
}

/** Preserve Activity names and arguments; the SDK capability is never serialized into history. */
export function createAcquisitionNetworkWorkerActivities(
  load: () => Promise<
    Pick<Awaited<ReturnType<typeof createMediaNetworkRuntime>>, "acquisition">
  >,
): Pick<
  MediaNetworkActivities,
  "reconcileMediaIntent" | "submitMediaTorrent" | "observeMediaAcquisition"
> {
  return {
    reconcileMediaIntent: (input) =>
      mediaNetworkCall(async (execution) => {
        const runtime = await load();
        if (execution.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.acquisition.reconcileMediaIntent(input, execution);
      }),
    submitMediaTorrent: (input) =>
      mediaNetworkCall(async (execution) => {
        const runtime = await load();
        if (execution.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.acquisition.submitMediaTorrent(input, execution);
      }),
    observeMediaAcquisition: (input) =>
      mediaNetworkCall(async (execution) => {
        const runtime = await load();
        if (execution.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.acquisition.observeMediaAcquisition(input, execution);
      }),
  };
}

export function createAcquisitionFileWorkerActivities(
  load: () => Promise<AcquisitionFileRuntime>,
): Pick<
  MediaFileActivities,
  | "exposeMediaUpgradeV1"
  | "abortMediaUpgradeV1"
  | "retireMediaUpgradeAliasV1"
  | "inspectAndStageMedia"
  | "promoteMediaFiles"
  | "cleanupSupersededMediaFile"
  | "prepareSeriesPackPublication"
  | "stageSeriesPackMembersV1"
  | "sealSeriesPackStagingV1"
  | "prepareSeriesPackMembersPublicationV1"
  | "sealSeriesPackPublicationIntentV1"
  | "publishSeriesPackMembersV1"
  | "sealSeriesPackPublicationOutcomeV1"
  | "compensateSeriesPackMembersV1"
  | "sealSeriesPackCompensationV1"
  | "rollbackPublishedSeriesPackV1"
> {
  return {
    exposeMediaUpgradeV1: (input) =>
      callUpgradeFiles(load, "media-upgrade-expose", (acquisition, execution) =>
        acquisition.exposeMediaUpgradeV1(input, execution),
      ),
    abortMediaUpgradeV1: (input) =>
      callUpgradeFiles(load, "media-upgrade-abort", (acquisition, execution) =>
        acquisition.abortMediaUpgradeV1(input, execution),
      ),
    retireMediaUpgradeAliasV1: (input) =>
      callUpgradeFiles(load, "media-upgrade-retire", (acquisition, execution) =>
        acquisition.retireMediaUpgradeAliasV1(input, execution),
      ),
    ...createSeriesPackStagingWorkerActivitiesV1(load),
    ...createSeriesPackPublicationWorkerActivitiesV1(load),
    prepareSeriesPackPublication: (input) =>
      mediaExecutionCall(async (sdk) => {
        const runtime = await load();
        if (sdk.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.acquisition.prepareSeriesPackPublication(input, {
          signal: sdk.signal,
          checkpoint: () => sdk.checkpoint("series-pack-publication-prepare"),
        });
      }),
    cleanupSupersededMediaFile: (input) =>
      mediaExecutionCall(async (sdk) => {
        const runtime = await load();
        if (sdk.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.acquisition.cleanupSupersededMediaFile(input, {
          signal: sdk.signal,
          checkpoint: () => sdk.checkpoint("media-upgrade-cleanup"),
        });
      }),
    inspectAndStageMedia: (input) =>
      mediaExecutionCall(async (sdk) => {
        const runtime = await load();
        if (sdk.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return retryPublicationExpiry(
          await runtime.acquisition.inspectAndStageMedia(input, {
            signal: sdk.signal,
            checkpoint: () => sdk.checkpoint("media-inspection"),
          }),
        );
      }),
    promoteMediaFiles: (input) =>
      mediaExecutionCall(async (sdk) => {
        const runtime = await load();
        if (sdk.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return retryPublicationExpiry(
          await runtime.acquisition.promoteMediaFiles(input, {
            signal: sdk.signal,
            checkpoint: () => sdk.checkpoint("media-publication"),
          }),
        );
      }),
  };
}
