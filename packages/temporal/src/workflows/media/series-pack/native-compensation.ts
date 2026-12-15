import {
  ApplicationFailure,
  CancellationScope,
  proxyActivities,
  sleep,
} from "@temporalio/workflow";
import type {
  SeriesPackNativeFileActivitiesV1,
  SeriesPackNativeNetworkActivitiesV1,
} from "@shepherdjerred/media/native-series-pack-compensation";
import type {
  NativeRecoveryNetworkActivities,
  MediaNetworkActivities,
} from "@shepherdjerred/media/automation";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  NATIVE_FILE_ACTIVITY_OPTIONS,
  NATIVE_NETWORK_ACTIVITY_OPTIONS,
  finishNativeMediaOperation,
  runNativeRecoveryReview,
  withRefresh,
} from "#workflows/media/shared/native-refresh.ts";

type Review = Parameters<
  SeriesPackNativeFileActivitiesV1["prepareSeriesPackNativeCompensationV1"]
>[0];
type Apply = Parameters<
  SeriesPackNativeFileActivitiesV1["applySeriesPackNativeCompensationV1"]
>[0];
type Effect = Parameters<
  SeriesPackNativeFileActivitiesV1["compensateSeriesPackNativePublicationV1"]
>[0];
const network = proxyActivities<
  SeriesPackNativeNetworkActivitiesV1 &
    Pick<NativeRecoveryNetworkActivities, "nativeRecoveryState"> &
    Pick<MediaNetworkActivities, "finishMediaOperation">
>({
  ...NATIVE_NETWORK_ACTIVITY_OPTIONS,
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
});
const files = proxyActivities<SeriesPackNativeFileActivitiesV1>({
  ...NATIVE_FILE_ACTIVITY_OPTIONS,
  taskQueue: TASK_QUEUES.MEDIA_FILES,
});

async function finish(
  operationId: string,
  success: boolean,
  reason: string | null,
) {
  await finishNativeMediaOperation(
    network.finishMediaOperation,
    operationId,
    success,
    reason,
  );
}
async function review(input: Review, applying?: Apply) {
  await runNativeRecoveryReview({
    operationId: input.operationId,
    applying: applying !== undefined,
    failureReason: () => "series_pack_native_compensation_review_protected",
    getState: () => network.nativeRecoveryState(input),
    runFiles: () =>
      applying === undefined
        ? files.prepareSeriesPackNativeCompensationV1(input)
        : files.applySeriesPackNativeCompensationV1(applying),
    observe: () => network.observeSeriesPackNativeCompensationV1(input),
    finishMediaOperation: network.finishMediaOperation,
  });
}
export async function prepare(input: Review) {
  await review({ planId: input.planId, operationId: input.operationId });
}
export async function apply(input: Apply) {
  const command = {
    planId: input.planId,
    operationId: input.operationId,
    planHash: input.planHash,
  };
  await review(
    { planId: command.planId, operationId: command.operationId },
    command,
  );
}
function effect(input: Effect): Effect {
  return {
    schemaVersion: input.schemaVersion,
    continuationId: input.continuationId,
    operationId: input.operationId,
    recoveryEpoch: input.recoveryEpoch,
  };
}
export async function compensate(raw: Effect) {
  const input = effect(raw);
  try {
    const prior = await network.seriesPackNativeCompensationStateV1(input);
    if (prior.state === "compensated") {
      await finish(input.operationId, true, null);
      return;
    }
    const observation =
      await network.observeSeriesPackNativeCompensationExecutionV1(input);
    if (observation.status !== "ready") {
      await finish(
        input.operationId,
        observation.status === "compensated",
        observation.reason,
      );
      return;
    }
    const result = await withRefresh(
      () => files.compensateSeriesPackNativePublicationV1(input),
      async () => {
        const fresh =
          await network.observeSeriesPackNativeCompensationExecutionV1(input);
        if (fresh.status !== "ready")
          throw ApplicationFailure.nonRetryable(
            "Series pack compensation execution evidence changed",
            "SeriesPackCompensationEvidenceChanged",
          );
      },
    );
    await finish(
      input.operationId,
      result.status === "compensated",
      result.reason,
    );
  } catch (error) {
    const settled = await CancellationScope.nonCancellable(async () => {
      const state = await network.seriesPackNativeCompensationStateV1(input);
      const success = state.state === "compensated";
      await finish(
        input.operationId,
        success,
        success ? null : "series_pack_native_compensation_execution_protected",
      );
      return success;
    });
    if (!settled) throw error;
  }
}
export async function publish(raw: Effect) {
  const input = effect(raw);
  try {
    const prior = await network.seriesPackNativeCompensationStateV1(input);
    if (prior.publicationVerified) {
      await finish(input.operationId, true, null);
      return;
    }
    for (let poll = 0; poll < 30; poll++) {
      const result = await network.publishSeriesPackNativeCompensationV1(input);
      if (result.status !== "waiting") {
        await finish(
          input.operationId,
          result.status === "available",
          result.reason,
        );
        return;
      }
      await sleep("1 minute");
    }
    await finish(
      input.operationId,
      false,
      "series_pack_compensation_plex_verification_pending",
    );
  } catch (error) {
    const settled = await CancellationScope.nonCancellable(async () => {
      const state = await network.seriesPackNativeCompensationStateV1(input);
      await finish(
        input.operationId,
        state.publicationVerified,
        state.publicationVerified
          ? null
          : "series_pack_compensation_plex_verification_protected",
      );
      return state.publicationVerified;
    });
    if (!settled) throw error;
  }
}
