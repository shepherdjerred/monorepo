import { fileURLToPath } from "node:url";
import { historyFromJSON } from "@temporalio/common/proto-utils";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import subtitleHistory from "./fixtures/media-simplification-subtitle-movie-scope.history.json" with { type: "json" };
import capacityHistory from "./fixtures/media-simplification-capacity-mounts.history.json" with { type: "json" };
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const workflowsPath = fileURLToPath(new URL("../index.ts", import.meta.url));

// Real prod histories recorded before the media simplification (#6749). They
// lack the simplification patch markers and must keep replaying their original
// Activity sequence.
test.each([
  {
    fixture: "subtitle movie scope",
    json: subtitleHistory,
    workflowId: "media-operation-4fea4144-ea73-43a1-bd0b-b97700723a9b",
  },
  {
    fixture: "capacity mounts",
    json: capacityHistory,
    workflowId: "media-capacity-workflow-2026-12-23T02:46:00Z",
  },
])(
  "retained pre-simplification history $fixture replays",
  async (item) => {
    const history = historyFromJSON(item.json);
    const workflowBundle = await workflowBundleFor(workflowsPath);
    await expect(
      Worker.runReplayHistory({ workflowBundle }, history, item.workflowId),
    ).resolves.toBeUndefined();
  },
  120_000,
);
