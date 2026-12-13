import { ScheduleNotFoundError } from "@temporalio/client";
import { expect, test } from "vitest";
import { assertPresentationOwnership } from "./ownership.ts";

const execution = { workflowId: "media-scheduled-123", runId: "456" };
const active = {
  state: { paused: false },
  action: { workflowType: "syncMediaPlexPresentationWorkflow" },
  info: {
    runningActions: [
      {
        workflow: {
          workflowId: execution.workflowId,
          firstExecutionRunId: execution.runId,
        },
      },
    ],
  },
};

function source(schedule = active) {
  return {
    namespace: "prod",
    async schedule(id: string) {
      if (id === "media-plex-presentation") return schedule;
      if (id === "kometa-daily") throw new ScheduleNotFoundError("removed", id);
      throw new Error("Unexpected schedule");
    },
    runningKometa: async () => 0,
  };
}

test("only the exclusive, scheduled, production execution can synchronize once Kometa is gone", async () => {
  await expect(
    assertPresentationOwnership(source(), execution),
  ).resolves.toBeUndefined();
  for (const blocked of [
    { ...source(), namespace: "dev" },
    source({ ...active, state: { paused: true } }),
    source({
      ...active,
      action: { workflowType: "compareMediaPlexPresentationWorkflow" },
    }),
    source({ ...active, info: { runningActions: [] } }),
    source({
      ...active,
      info: {
        runningActions: [
          ...active.info.runningActions,
          ...active.info.runningActions,
        ],
      },
    }),
    { ...source(), schedule: async () => active },
    { ...source(), runningKometa: async () => 1 },
    {
      ...source(),
      runningKometa: async () => {
        throw new Error("Visibility unavailable");
      },
    },
  ])
    await expect(
      assertPresentationOwnership(blocked, execution),
    ).rejects.toThrow();
  await expect(
    assertPresentationOwnership(source(), { ...execution, runId: "manual" }),
  ).rejects.toThrow();
});

test("an unavailable schedule service is not evidence of retirement", async () => {
  const blocked = {
    ...source(),
    schedule: async (id: string) => {
      if (id === "kometa-daily") throw new Error("permission denied");
      return active;
    },
  };
  await expect(assertPresentationOwnership(blocked, execution)).rejects.toThrow(
    "permission denied",
  );
});
