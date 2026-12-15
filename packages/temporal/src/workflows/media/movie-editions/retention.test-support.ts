import { expect } from "vitest";
import {
  runMediaRetentionScenario,
  type RetentionTestEffect,
  type RetentionTestMode,
} from "#workflows/media/testing/retention.test-support.ts";

export const workflowsPath = new URL("retention.ts", import.meta.url).pathname;
export const retentionInput = {
  schemaVersion: 4 as const,
  operationId: "1d939b2b-d177-4236-a92a-d9f431bb3ec3",
  mediaId: "17e747b3-9c31-4901-908a-91821b58906e",
  generation: 1,
  scope: {
    rootMediaId: "17e747b3-9c31-4901-908a-91821b58906e",
    mediaId: "17e747b3-9c31-4901-908a-91821b58906e",
    edition: "extended_cut" as const,
  },
};

const decisionId = "993cff6c-454e-4e1d-9390-3cb9f690c461";

export async function runRetentionScenario(
  effect: RetentionTestEffect,
  mode: RetentionTestMode,
) {
  const completions: string[] = [];
  const outcome = await runMediaRetentionScenario({
    effect,
    mode,
    workflowsPath,
    workflowName: "retainMovieEditionV4Workflow",
    workflowArg: {
      ...retentionInput,
      kind: "retain_movie_edition_v4",
      recoveryEpoch: 1,
      cursor: null,
      scope: { ...retentionInput.scope, outboxOnly: "discard" },
    },
    decisionId,
    evaluateActivityName: "evaluateMovieRetentionV4",
    quarantineActivityName: "quarantineMovieFilesV4",
    purgeActivityName: "purgeMovieFilesV4",
    assertEvaluateInput: (input) => {
      expect(input).toEqual(retentionInput);
    },
    assertFileInput: (input) => {
      expect(input).toEqual({
        schemaVersion: 4,
        operationId: retentionInput.operationId,
        decisionId,
        scope: retentionInput.scope,
      });
    },
    extraNetworkActivities: ({ getEffects, getFinishes }) => ({
      completeMovieRemovalV4: (input: unknown) => {
        expect(input).toEqual({
          schemaVersion: 4,
          operationId: retentionInput.operationId,
          decisionId,
          scope: retentionInput.scope,
          stage: effect === "purge" ? "purged" : "quarantined",
        });
        expect(getEffects()).toBe(1);
        expect(getFinishes()).toEqual([]);
        completions.push(effect);
        return mode === "completion_obsolete"
          ? { status: "obsolete", reason: "selected_completion_obsolete" }
          : { status: "completed", reason: null };
      },
    }),
  });
  return { ...outcome, completions };
}
