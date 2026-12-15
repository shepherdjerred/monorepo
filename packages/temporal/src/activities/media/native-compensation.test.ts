import {
  createNativeCompensationFileAdapter,
  nativeCompensationFileActivities,
} from "./native-compensation.ts";
import type { compensationExecution } from "./compensation-execution.ts";
import { registerNativeFileAdapterSuite } from "./testing/native-file-adapter-suite.ts";

type Execution = ReturnType<typeof compensationExecution>;
type Activities = ReturnType<typeof createNativeCompensationFileAdapter>;

registerNativeFileAdapterSuite({
  facetKey: "compensation",
  effect: {
    schemaVersion: 1 as const,
    continuationId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
    recoveryEpoch: 1,
  },
  expectedFailure: {
    type: "CompensationActivityFailure",
    message: "Compensation Activity failed; review protected operation status",
    cause: undefined,
    details: [{ schemaVersion: 1, code: "sdk_deadline_exceeded" }],
  },
  expectedExecutionKeys: [
    "assertActive",
    "checkpoint",
    "expiresAtMs",
    "signal",
  ],
  registeredActivities: nativeCompensationFileActivities,
  createAdapter: createNativeCompensationFileAdapter,
  createRuntime: (
    consume: (execution: Execution, input: unknown) => Promise<void>,
  ) => ({
    nativeFiles: {
      compensation(execution: Execution): Activities {
        return {
          prepareNativeCompensationFiles: (input) => consume(execution, input),
          applyNativeCompensationFiles: (input) => consume(execution, input),
          compensateNativePublicationFiles: async (input) => {
            await consume(execution, input);
            return { status: "compensated" as const, reason: null };
          },
        };
      },
    },
  }),
  invoke: (activities, name, { prepare, apply, effect }) => {
    if (name === "prepare")
      return activities.prepareNativeCompensationFiles(prepare);
    return name === "apply"
      ? activities.applyNativeCompensationFiles(apply)
      : activities.compensateNativePublicationFiles(effect);
  },
});
