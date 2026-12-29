import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import type { CheckPrMergeConflictsInput } from "#shared/schemas.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

test("checks fresh PRs and main pushes with no repo-automation slot available", async () => {
  const workflowBundle = await workflowBundleFor(
    new URL("check-pr-merge-conflicts.ts", import.meta.url).pathname,
  );
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  try {
    const connection = env.nativeConnection;
    const workflows = await Worker.create({
      connection,
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowBundle,
    });
    const seen: CheckPrMergeConflictsInput[] = [];
    const activities = await Worker.create({
      connection,
      taskQueue: TASK_QUEUES.PR_CONFLICTS,
      activities: {
        runCheckPrMergeConflicts(input: CheckPrMergeConflictsInput) {
          seen.push(input);
        },
      },
    });
    const repo = { owner: "owner", repo: "repo" };
    const inputs: CheckPrMergeConflictsInput[] = [
      {
        ...repo,
        kind: "single-pr",
        prNumber: 1,
        headSha: "head",
        baseRef: "main",
      },
      { ...repo, kind: "all-prs", mainSha: "main" },
    ];
    await activities.runUntil(() =>
      workflows.runUntil(async () => {
        for (const input of inputs) {
          await env.client.workflow.execute("checkPrMergeConflictsWorkflow", {
            workflowId: crypto.randomUUID(),
            taskQueue: TASK_QUEUES.WORKFLOWS,
            args: [input],
          });
        }
      }),
    );
    expect(seen).toEqual(inputs);
  } finally {
    await env.teardown();
  }
}, 60_000);
