import {
  CancellationScope,
  proxyActivities,
  sleep,
} from "@temporalio/workflow";
import type {
  NativeCompensationNetworkActivities,
  NativeCompensationFileActivities,
  NativeCompensationPrepareInput,
  NativeCompensationApplyInput,
  NativeCompensationActivityInput,
} from "@shepherdjerred/media/native-compensation";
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
} from "./shared/native-refresh.ts";

const network = proxyActivities<
  NativeCompensationNetworkActivities &
    Pick<NativeRecoveryNetworkActivities, "nativeRecoveryState"> &
    Pick<MediaNetworkActivities, "finishMediaOperation">
>({
  ...NATIVE_NETWORK_ACTIVITY_OPTIONS,
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
});
const files = proxyActivities<NativeCompensationFileActivities>({
  ...NATIVE_FILE_ACTIVITY_OPTIONS,
  taskQueue: TASK_QUEUES.MEDIA_FILES,
});

async function review(
  input: NativeCompensationPrepareInput,
  applying?: NativeCompensationApplyInput,
) {
  await runNativeRecoveryReview({
    operationId: input.operationId,
    applying: applying !== undefined,
    failureReason: () => "native_compensation_review_protected",
    getState: () => network.nativeRecoveryState(input),
    runFiles: () =>
      applying === undefined
        ? files.prepareNativeCompensationFiles(input)
        : files.applyNativeCompensationFiles(applying),
    observe: () => network.observeNativeCompensation(input),
    finishMediaOperation: network.finishMediaOperation,
  });
}
export async function prepare(input: NativeCompensationPrepareInput) {
  await review({ planId: input.planId, operationId: input.operationId });
}
export async function apply(input: NativeCompensationApplyInput) {
  const command = {
    planId: input.planId,
    operationId: input.operationId,
    planHash: input.planHash,
  };
  await review(command, command);
}

export async function compensate(
  raw: NativeCompensationActivityInput,
): Promise<void> {
  const input = activityInput(raw);
  try {
    const prior = await network.nativeCompensationState(input);
    if (prior.state === "compensated") {
      await finish(input.operationId, true, null);
      return;
    }
    const observation = await network.observeNativeCompensationExecution(input);
    if (observation.status !== "ready") {
      await finish(
        input.operationId,
        observation.status === "compensated",
        observation.reason,
      );
      return;
    }
    const result = await withRefresh(
      () => files.compensateNativePublicationFiles(input),
      async () => {
        const fresh = await network.observeNativeCompensationExecution(input);
        if (fresh.status !== "ready")
          throw new Error("Compensation execution evidence changed");
      },
    );
    await finish(
      input.operationId,
      result.status === "compensated",
      result.reason,
    );
  } catch (error) {
    const settled = await CancellationScope.nonCancellable(async () => {
      const state = await network.nativeCompensationState(input);
      const success = state.state === "compensated";
      await finish(
        input.operationId,
        success,
        success ? null : "native_compensation_execution_protected",
      );
      return success;
    });
    if (!settled) throw error;
  }
}

/** Only the separately stored, freshly authorized household publication command reaches here. */
export async function publish(
  raw: NativeCompensationActivityInput,
): Promise<void> {
  const input = activityInput(raw);
  try {
    const prior = await network.nativeCompensationState(input);
    if (prior.publicationVerified) {
      await finish(input.operationId, true, null);
      return;
    }
    for (let poll = 0; poll < 30; poll++) {
      const result = await network.publishCompensatedMedia(input);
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
      "compensation_plex_verification_pending",
    );
  } catch (error) {
    const settled = await CancellationScope.nonCancellable(async () => {
      const state = await network.nativeCompensationState(input);
      await finish(
        input.operationId,
        state.publicationVerified,
        state.publicationVerified
          ? null
          : "compensation_plex_verification_protected",
      );
      return state.publicationVerified;
    });
    if (!settled) throw error;
  }
}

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

function activityInput(
  input: NativeCompensationActivityInput,
): NativeCompensationActivityInput {
  return {
    schemaVersion: input.schemaVersion,
    continuationId: input.continuationId,
    operationId: input.operationId,
    recoveryEpoch: input.recoveryEpoch,
  };
}
