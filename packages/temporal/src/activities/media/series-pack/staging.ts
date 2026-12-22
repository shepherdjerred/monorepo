import type { MediaFileActivities } from "@shepherdjerred/media/automation";
import type { createMediaFileRuntime } from "@shepherdjerred/media/automation/network";
import { CancelledFailure } from "@temporalio/common";
import { mediaExecutionCall } from "#activities/media/execution.ts";

/** Each batch Activity checks cancellation across lazy runtime loading. */
export function createSeriesPackStagingWorkerActivitiesV1(
  load: () => Promise<
    Pick<Awaited<ReturnType<typeof createMediaFileRuntime>>, "acquisition">
  >,
): Pick<
  MediaFileActivities,
  "stageSeriesPackMembersV1" | "sealSeriesPackStagingV1"
> {
  return {
    stageSeriesPackMembersV1: (input) =>
      mediaExecutionCall(async (sdk) => {
        const runtime = await load();
        if (sdk.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.acquisition.stageSeriesPackMembersV1(input, {
          signal: sdk.signal,
          checkpoint: () => sdk.checkpoint("series-pack-member-staging"),
        });
      }),
    sealSeriesPackStagingV1: (input) =>
      mediaExecutionCall(async (sdk) => {
        const runtime = await load();
        if (sdk.signal.aborted)
          throw new CancelledFailure("Media Activity cancelled");
        return runtime.acquisition.sealSeriesPackStagingV1(input, {
          signal: sdk.signal,
          checkpoint: () => sdk.checkpoint("series-pack-staging-seal"),
        });
      }),
  };
}
