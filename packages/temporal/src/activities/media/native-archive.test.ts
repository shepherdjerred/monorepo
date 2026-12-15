import { expect } from "vitest";
import {
  createNativeArchiveFileAdapter,
  nativeArchiveFileActivities,
} from "./native-archive.ts";
import type { archiveExecution } from "./archive-execution.ts";
import { registerNativeFileAdapterSuite } from "./testing/native-file-adapter-suite.ts";

type Execution = ReturnType<typeof archiveExecution>;
type Activities = ReturnType<typeof createNativeArchiveFileAdapter>;

registerNativeFileAdapterSuite({
  facetKey: "archive",
  effect: {
    schemaVersion: 1 as const,
    kind: "cleanup_native_archive" as const,
    generations: {},
    continuationId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
    recoveryEpoch: 1,
  },
  expectedFailure: {
    type: "ArchiveActivityFailure",
    message: "Archive Activity failed; review protected operation status",
    cause: undefined,
    details: undefined,
  },
  expectedExecutionKeys: [
    "assertActive",
    "checkpoint",
    "expiresAtMs",
    "observed",
    "signal",
  ],
  registeredActivities: nativeArchiveFileActivities,
  createAdapter: createNativeArchiveFileAdapter,
  createRuntime: (
    consume: (execution: Execution, input: unknown) => Promise<void>,
  ) => ({
    nativeFiles: {
      archive(execution: Execution): Activities {
        return {
          prepareNativeArchiveFiles: (input) => consume(execution, input),
          applyNativeArchiveFiles: (input) => consume(execution, input),
          cleanupNativeArchiveFiles: async (input) => {
            await consume(execution, input);
            return { status: "cleaned" as const };
          },
        };
      },
    },
  }),
  invoke: (activities, name, { prepare, apply, effect }) => {
    if (name === "prepare")
      return activities.prepareNativeArchiveFiles(prepare);
    return name === "apply"
      ? activities.applyNativeArchiveFiles(apply)
      : activities.cleanupNativeArchiveFiles(effect);
  },
  assertObserved: (execution, expected) => {
    expect(execution.observed).toEqual(expected);
  },
});
