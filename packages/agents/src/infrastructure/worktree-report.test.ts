import { expect, test } from "vitest";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";

test("worktrees.report stores createdByAgent on the child checkout", async () => {
  const repo = new InMemoryAgentsRepository();
  const reported = await repo.reportWorktree(
    {
      machineId: "macbook",
      hostname: "macbook",
      path: "/work/child",
      agentKey: "claude-code:child",
      createdByAgent: true,
    },
    new Date("2026-12-15T00:00:00.000Z"),
  );
  expect(reported).toMatchObject({
    agentKey: "claude-code:child",
    path: "/work/child",
    createdByAgent: true,
    status: "active",
  });
});
