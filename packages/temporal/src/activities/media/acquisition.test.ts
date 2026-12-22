import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, expect, test, vi } from "vitest";
import type { PlexExecution } from "@shepherdjerred/media/plex-events";
import type { createMediaFileRuntime } from "@shepherdjerred/media/automation/network";
import {
  createAcquisitionNetworkWorkerActivities,
  createAcquisitionFileWorkerActivities,
} from "./acquisition.ts";

afterEach(() => vi.restoreAllMocks());
const input = {
  cleanupId: "00000000-0000-4000-8000-000000000004",
  operationId: "00000000-0000-4000-8000-000000000001",
  attemptId: "00000000-0000-4000-8000-000000000002",
  mediaId: "00000000-0000-4000-8000-000000000003",
  generation: 1,
  batchIndex: 0,
  kind: "ordinary" as const,
};
const networkMethods = [
  "reconcileMediaIntent",
  "submitMediaTorrent",
  "observeMediaAcquisition",
] as const;
const fileMethods = [
  "exposeMediaUpgradeV1",
  "abortMediaUpgradeV1",
  "retireMediaUpgradeAliasV1",
  "inspectAndStageMedia",
  "promoteMediaFiles",
  "cleanupSupersededMediaFile",
  "prepareSeriesPackPublication",
  "stageSeriesPackMembersV1",
  "sealSeriesPackStagingV1",
  "prepareSeriesPackMembersPublicationV1",
  "sealSeriesPackPublicationIntentV1",
  "publishSeriesPackMembersV1",
  "sealSeriesPackPublicationOutcomeV1",
  "compensateSeriesPackMembersV1",
  "sealSeriesPackCompensationV1",
  "rollbackPublishedSeriesPackV1",
] as const;
type FileExecution = Parameters<
  Awaited<
    ReturnType<typeof createMediaFileRuntime>
  >["acquisition"]["promoteMediaFiles"]
>[1];

function environment(at: number) {
  return new MockActivityEnvironment({
    scheduledTimestampMs: at,
    currentAttemptScheduledTimestampMs: at,
    startToCloseTimeoutMs: 120_000,
    scheduleToCloseTimeoutMs: 180_000,
    heartbeatTimeoutMs: 30_000,
  });
}
function networkRuntime(check: (execution: PlexExecution) => void) {
  return {
    acquisition: {
      reconcileMediaIntent: (_input: unknown, execution: PlexExecution) => {
        check(execution);
        return Promise.resolve({
          status: "waiting" as const,
          attemptId: null,
          reason: null,
        });
      },
      submitMediaTorrent: (_input: unknown, execution: PlexExecution) => {
        check(execution);
        return Promise.resolve({ status: "submitted" as const, reason: null });
      },
      observeMediaAcquisition: (_input: unknown, execution: PlexExecution) => {
        check(execution);
        return Promise.resolve({ status: "ready" as const, reason: null });
      },
    },
  };
}
function fileRuntime(check: (execution: FileExecution) => void) {
  return {
    acquisition: {
      exposeMediaUpgradeV1: (_input: unknown, execution: FileExecution) => {
        check(execution);
        return Promise.resolve({
          status: "exposed" as const,
          nextBatchIndex: null,
        });
      },
      abortMediaUpgradeV1: (_input: unknown, execution: FileExecution) => {
        check(execution);
        return Promise.resolve({
          status: "aborted" as const,
          nextBatchIndex: null,
        });
      },
      retireMediaUpgradeAliasV1: (
        _input: unknown,
        execution: FileExecution,
      ) => {
        check(execution);
        return Promise.resolve({
          status: "retired" as const,
          nextBatchIndex: null,
        });
      },
      rollbackPublishedSeriesPackV1: (
        _input: unknown,
        execution: FileExecution,
      ) => {
        check(execution);
        return Promise.resolve({ status: "rolled_back" as const });
      },
      prepareSeriesPackMembersPublicationV1: (
        _input: unknown,
        execution: FileExecution,
      ) => {
        check(execution);
        return Promise.resolve({
          status: "prepared" as const,
          receiptId: input.operationId,
          nextBatchIndex: null,
        });
      },
      sealSeriesPackPublicationIntentV1: (
        _input: unknown,
        execution: FileExecution,
      ) => {
        check(execution);
        return Promise.resolve({ status: "prepared" as const });
      },
      publishSeriesPackMembersV1: (
        _input: unknown,
        execution: FileExecution,
      ) => {
        check(execution);
        return Promise.resolve({
          status: "published" as const,
          receiptId: input.operationId,
          nextBatchIndex: null,
        });
      },
      sealSeriesPackPublicationOutcomeV1: (
        _input: unknown,
        execution: FileExecution,
      ) => {
        check(execution);
        return Promise.resolve({ status: "published" as const });
      },
      compensateSeriesPackMembersV1: (
        _input: unknown,
        execution: FileExecution,
      ) => {
        check(execution);
        return Promise.resolve({
          status: "compensated" as const,
          receiptId: input.operationId,
          nextBatchIndex: null,
        });
      },
      sealSeriesPackCompensationV1: (
        _input: unknown,
        execution: FileExecution,
      ) => {
        check(execution);
        return Promise.resolve({ status: "compensated" as const });
      },
      stageSeriesPackMembersV1: (_input: unknown, execution: FileExecution) => {
        check(execution);
        return Promise.resolve({
          status: "staged" as const,
          receiptId: input.operationId,
          nextBatchIndex: null,
        });
      },
      sealSeriesPackStagingV1: (_input: unknown, execution: FileExecution) => {
        check(execution);
        return Promise.resolve({ status: "staged" as const });
      },
      prepareSeriesPackPublication: (
        _input: unknown,
        execution: FileExecution,
      ) => {
        check(execution);
        return Promise.resolve({ status: "prepared" as const });
      },
      cleanupSupersededMediaFile: (
        _input: unknown,
        execution: FileExecution,
      ) => {
        check(execution);
        return Promise.resolve({ status: "purged" as const });
      },
      inspectAndStageMedia: (_input: unknown, execution: FileExecution) => {
        check(execution);
        return Promise.resolve({ status: "staged" as const });
      },
      promoteMediaFiles: (_input: unknown, execution: FileExecution) => {
        check(execution);
        return Promise.resolve({ status: "published" as const });
      },
    },
  };
}

test.each(networkMethods)(
  "%s dispatches with active execution across a cold runtime load",
  async (method) => {
    const at = Date.now();
    const effect = vi.fn((execution: PlexExecution) => {
      expect(execution.signal.aborted).toBe(false);
    });
    const activity = createAcquisitionNetworkWorkerActivities(() =>
      Promise.resolve(networkRuntime(effect)),
    )[method];
    await environment(at).run(activity, input);
    expect(effect).toHaveBeenCalledTimes(1);
  },
);

test.each(fileMethods)(
  "%s dispatches with active Files execution across lazy loading",
  async (method) => {
    const at = Date.now();
    const effect = vi.fn((execution: FileExecution) => {
      expect(execution.signal.aborted).toBe(false);
    });
    const activity = createAcquisitionFileWorkerActivities(() =>
      Promise.resolve(fileRuntime(effect)),
    )[method];
    await environment(at).run(activity, input);
    expect(effect).toHaveBeenCalledTimes(1);
  },
);

test("cancellation cannot invoke acquisition or file facets during a cold runtime load", async () => {
  const at = Date.now();
  const effect = vi.fn();
  for (const method of networkMethods) {
    const env = environment(at);
    const activity = createAcquisitionNetworkWorkerActivities(() => {
      env.cancel();
      return Promise.resolve(networkRuntime(effect));
    })[method];
    await expect(env.run(activity, input)).rejects.toThrow("cancelled");
  }
  for (const method of fileMethods) {
    const env = environment(at);
    const activity = createAcquisitionFileWorkerActivities(() => {
      env.cancel();
      return Promise.resolve(fileRuntime(effect));
    })[method];
    await expect(env.run(activity, input)).rejects.toThrow("cancelled");
  }
  expect(effect).not.toHaveBeenCalled();
});

test.each([
  ["inspectAndStageMedia", "blocked"],
  ["promoteMediaFiles", "blocked"],
  ["exposeMediaUpgradeV1", "protected"],
  ["abortMediaUpgradeV1", "protected"],
  ["retireMediaUpgradeAliasV1", "protected"],
] as const)(
  "%s retries only exact local publication invocation expiry",
  async (method, status) => {
    const at = Date.now();
    for (const reason of [
      "publication_authority_expired",
      "publication_storage_authority_expired",
      "plex_library_access_required",
      "intent_obsolete",
    ]) {
      const result = { status, reason };
      const activity = createAcquisitionFileWorkerActivities(() =>
        Promise.resolve({
          acquisition: {
            ...fileRuntime(vi.fn()).acquisition,
            [method]: () => Promise.resolve(result),
          },
        }),
      )[method];
      const pending = environment(at).run(activity, input);
      await (reason === "publication_authority_expired"
        ? expect(pending).rejects.toMatchObject({
            type: "CompensationActivityFailure",
            nonRetryable: false,
          })
        : expect(pending).resolves.toEqual(result));
    }
  },
);
