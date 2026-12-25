import { expect, test } from "vitest";
import { imagesScorecard } from "#lib/ci/scorecard/images.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";

function push(
  number: number,
  stepStarted: number | undefined,
  extra: Partial<WoodpeckerPipeline> = {},
): WoodpeckerPipeline {
  return {
    number,
    commit: String(number).padStart(40, "0"),
    status: "success",
    event: "push",
    branch: "main",
    created: number * 1000,
    finished: number * 1000 + 5000,
    workflows: [
      { name: "catalog-reconcile", state: "success", finished: 100 },
      { name: "verify", state: "success", finished: 400 },
      {
        name: "images",
        state: stepStarted === undefined ? "skipped" : "success",
        children: [
          {
            id: number,
            pid: 1,
            name: "prepare-clone",
            state: "success",
            exit_code: 0,
            ...(stepStarted === undefined ? {} : { started: stepStarted }),
          },
        ],
      },
    ],
    ...extra,
  };
}

test("times the images wait from its last dependency to its first step", () => {
  const card = imagesScorecard([
    push(1, 460),
    push(2, 1000),
    // A PR pipeline and a push whose verify failed never waited for images.
    push(3, 9000, { event: "pull_request" }),
    push(4, undefined, {
      status: "failure",
      workflows: [
        { name: "verify", state: "failure", finished: 400 },
        { name: "images", state: "skipped" },
      ],
    }),
  ]);
  expect(card.wait).toEqual({ count: 2, p50Seconds: 60, p90Seconds: 600 });
  expect(card.superseded).toBe(0);
});

test("counts a push stopped while waiting once a newer push existed", () => {
  const card = imagesScorecard([
    push(1, undefined, { status: "killed" }),
    push(2, undefined, { status: "killed" }),
  ]);
  // Push 2 is the newest: nothing superseded it.
  expect(card.superseded).toBe(1);
  expect(card.wait.count).toBe(0);
});
