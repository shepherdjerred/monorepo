import type { MediaFileActivities } from "@shepherdjerred/media/automation";
import type { createMediaFileRuntime } from "@shepherdjerred/media/automation/network";
import { CancelledFailure } from "@temporalio/common";
import { mediaExecutionCall } from "#activities/media/execution.ts";

type Runtime = Pick<
  Awaited<ReturnType<typeof createMediaFileRuntime>>,
  "acquisition"
>;
type Names =
  | "rollbackPublishedSeriesPackV1"
  | "prepareSeriesPackMembersPublicationV1"
  | "sealSeriesPackPublicationIntentV1"
  | "publishSeriesPackMembersV1"
  | "sealSeriesPackPublicationOutcomeV1"
  | "compensateSeriesPackMembersV1"
  | "sealSeriesPackCompensationV1";
type Execution = Parameters<
  Runtime["acquisition"]["publishSeriesPackMembersV1"]
>[1];

/** Every actual Activity checks cancellation across lazy loading. */
export function createSeriesPackPublicationWorkerActivitiesV1(
  load: () => Promise<Runtime>,
): Pick<MediaFileActivities, Names> {
  const invoke = <Result>(
    phase: string,
    work: (runtime: Runtime, execution: Execution) => Promise<Result>,
  ) =>
    mediaExecutionCall(async (sdk) => {
      const runtime = await load();
      if (sdk.signal.aborted)
        throw new CancelledFailure("Media Activity cancelled");
      return work(runtime, {
        signal: sdk.signal,
        checkpoint: () => sdk.checkpoint(phase),
      });
    });
  return {
    rollbackPublishedSeriesPackV1: (input) =>
      invoke("series-pack-published-rollback", (runtime, execution) =>
        runtime.acquisition.rollbackPublishedSeriesPackV1(input, execution),
      ),
    prepareSeriesPackMembersPublicationV1: (input) =>
      invoke("series-pack-publication-prepare-batch", (runtime, execution) =>
        runtime.acquisition.prepareSeriesPackMembersPublicationV1(
          input,
          execution,
        ),
      ),
    sealSeriesPackPublicationIntentV1: (input) =>
      invoke("series-pack-publication-intent-seal", (runtime, execution) =>
        runtime.acquisition.sealSeriesPackPublicationIntentV1(input, execution),
      ),
    publishSeriesPackMembersV1: (input) =>
      invoke("series-pack-publication-physical-batch", (runtime, execution) =>
        runtime.acquisition.publishSeriesPackMembersV1(input, execution),
      ),
    sealSeriesPackPublicationOutcomeV1: (input) =>
      invoke("series-pack-publication-outcome-seal", (runtime, execution) =>
        runtime.acquisition.sealSeriesPackPublicationOutcomeV1(
          input,
          execution,
        ),
      ),
    compensateSeriesPackMembersV1: (input) =>
      invoke("series-pack-publication-inverse-batch", (runtime, execution) =>
        runtime.acquisition.compensateSeriesPackMembersV1(input, execution),
      ),
    sealSeriesPackCompensationV1: (input) =>
      invoke(
        "series-pack-publication-compensation-seal",
        (runtime, execution) =>
          runtime.acquisition.sealSeriesPackCompensationV1(input, execution),
      ),
  };
}
