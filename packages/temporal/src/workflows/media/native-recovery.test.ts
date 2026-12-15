import { test } from "vitest";
import { assertNativeProofScenario } from "./testing/native-proof.test-support.ts";

const workflowsPath = new URL("native-recovery.ts", import.meta.url).pathname;
test.each(["long-hash", "failure", "cancel", "lost-ack"] as const)(
  "native recovery %s preserves durable proof authority and replays",
  async (scenario) => {
    await assertNativeProofScenario({
      scenario,
      workflowsPath,
      workflowName: "applyNativeRecoveryWorkflow",
      observeActivityName: "observeNativeRecovery",
      applyActivityName: "applyNativeRecoveryFiles",
    });
  },
  60_000,
);
