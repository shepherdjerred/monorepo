import {
  CancellationScope,
  isCancellation,
  proxyActivities,
  sleep,
} from "@temporalio/workflow";
import type {
  NativeArchiveNetworkActivities,
  NativeArchiveFileActivities,
  NativeArchivePrepareInput,
  NativeArchiveApplyInput,
  CleanupNativeArchiveInput,
} from "@shepherdjerred/media/native-archive";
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
  NativeArchiveNetworkActivities &
    Pick<NativeRecoveryNetworkActivities, "nativeRecoveryState"> &
    Pick<MediaNetworkActivities, "finishMediaOperation">
>({
  ...NATIVE_NETWORK_ACTIVITY_OPTIONS,
  taskQueue: TASK_QUEUES.MEDIA_NETWORK,
});
const files = proxyActivities<NativeArchiveFileActivities>({
  ...NATIVE_FILE_ACTIVITY_OPTIONS,
  taskQueue: TASK_QUEUES.MEDIA_FILES,
});

async function run(
  input: NativeArchivePrepareInput,
  applyInput?: NativeArchiveApplyInput,
): Promise<void> {
  await runNativeRecoveryReview({
    operationId: input.operationId,
    applying: applyInput !== undefined,
    failureReason: () => "native_archive_evidence_requires_review",
    getState: () => network.nativeRecoveryState(input),
    runFiles: () =>
      applyInput === undefined
        ? files.prepareNativeArchiveFiles(input)
        : files.applyNativeArchiveFiles(applyInput),
    observe: () => network.observeNativeArchive(input),
    finishMediaOperation: network.finishMediaOperation,
  });
}
export async function prepare(input: NativeArchivePrepareInput): Promise<void> {
  await run(input);
}
export async function apply(input: NativeArchiveApplyInput): Promise<void> {
  await run(input, input);
}

export async function cleanup(input: CleanupNativeArchiveInput): Promise<void> {
  try {
    const state = await network.nativeArchiveCleanupState(input);
    if (state.state === "superseded") {
      await finish(
        input.operationId,
        true,
        "native_archive_approval_superseded",
      );
      return;
    }
    if (state.state === "cleaned") {
      await finish(input.operationId, true, null);
      return;
    }
    const delay = Date.parse(state.expiresAt) - Date.now();
    if (delay > 0) await sleep(delay);
    const observed = await network.observeNativeArchiveCleanup(input);
    if (observed.status !== "ready") {
      await finish(
        input.operationId,
        observed.status === "cleaned",
        observed.reason ?? null,
      );
      return;
    }
    const result = await withRefresh(
      () => files.cleanupNativeArchiveFiles(input),
      async () => {
        const evidence = await network.observeNativeArchiveCleanup(input);
        if (evidence.status !== "ready")
          throw new Error("Archive cleanup evidence changed");
      },
    );
    await finish(
      input.operationId,
      result.status === "cleaned",
      result.reason ?? null,
    );
  } catch (error) {
    const settled = await CancellationScope.nonCancellable(async () => {
      const state = await network.nativeArchiveCleanupState(input);
      if (state.state === "superseded") {
        await finish(
          input.operationId,
          true,
          "native_archive_approval_superseded",
        );
        return true;
      }
      const success = state.state === "cleaned";
      await finish(
        input.operationId,
        success,
        success
          ? null
          : isCancellation(error)
            ? "native_archive_cleanup_cancelled"
            : "native_archive_cleanup_requires_review",
      );
      return success;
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
