import { expect, test } from "vitest";
import {
  assertLongRetentionSuccess,
  runMediaRetentionScenario,
  type RetentionTestEffect,
  type RetentionTestMode,
} from "./testing/retention.test-support.ts";

const workflowsPath = new URL("retention.ts", import.meta.url).pathname;

function runRetentionScenario(
  effect: RetentionTestEffect,
  mode: Exclude<RetentionTestMode, "completion_obsolete">,
) {
  return runMediaRetentionScenario({
    effect,
    mode,
    workflowsPath,
    workflowName: "retainMediaWorkflow",
    workflowArg: { operationId: "operation", mediaId: "media", generation: 1 },
    decisionId: "decision",
    evaluateActivityName: "evaluateMediaRetention",
    quarantineActivityName: "quarantineMediaFiles",
    purgeActivityName: "purgeMediaFiles",
  });
}

test.each(["quarantine", "purge"] as const)(
  "%s refreshes authority while one files Activity verifies for more than 60 seconds",
  async (effect) => {
    const result = await runRetentionScenario(effect, "success");
    assertLongRetentionSuccess(result);
  },
  120_000,
);

test.each(["provider_failure", "intent_changed", "cancelled"] as const)(
  "retention %s cancels the pending file effect and stops observations",
  async (mode) => {
    const result = await runRetentionScenario("purge", mode);
    expect(result.result).toEqual(
      mode === "cancelled"
        ? { cancelled: true }
        : {
            status: "waiting",
            reason: "retention_refresh_failed_requires_reconciliation",
          },
    );
    expect(result.fileCalls).toBe(1);
    expect(result.effects).toBe(0);
    expect(result.cancelled).toBe(true);
    expect(result.finishes).toEqual(["reconciling"]);
  },
  60_000,
);
