import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { runRenovateProposalCanary } from "#workflows/index.ts";
import { runWorkflowWithActivityWorker } from "#workflows/test-support.ts";

const workflowPath = new URL("../index.ts", import.meta.url).pathname;

test("loads ranked input on repo automation and prepares on the isolated proposal queue", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const ranked = { candidates: [], rankedBaseSha: "a".repeat(40) };
  const expected = {
    outcome: "no-proposal",
    result: { candidateIds: [], attemptedCandidateIds: [], dispositions: [] },
  };
  try {
    const repoWorker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: TASK_QUEUES.REPO_AUTOMATION,
      activities: { loadRenovateProposalCanary: () => Promise.resolve(ranked) },
    });
    const workflowId = `test-renovate-proposal-${crypto.randomUUID()}`;
    const result = await repoWorker.runUntil(() =>
      runWorkflowWithActivityWorker(env, {
        activityTaskQueue: TASK_QUEUES.RENOVATE_PROPOSAL,
        workflowPath,
        activities: {
          proposeRenovateBundle: (input: unknown) => {
            expect(input).toEqual(ranked);
            return Promise.resolve(expected);
          },
        },
        execute: () =>
          env.client.workflow.execute(runRenovateProposalCanary, {
            args: [],
            taskQueue: TASK_QUEUES.WORKFLOWS,
            workflowId,
          }),
      }),
    );
    expect(result).toEqual(expected);
    const history = await env.client.workflow
      .getHandle(workflowId)
      .fetchHistory();
    const queues = history.events?.flatMap(
      (event) =>
        event.activityTaskScheduledEventAttributes?.taskQueue?.name ?? [],
    );
    expect(queues).toEqual([
      TASK_QUEUES.REPO_AUTOMATION,
      TASK_QUEUES.RENOVATE_PROPOSAL,
    ]);
    await Worker.runReplayHistory({ workflowsPath: workflowPath }, history);
  } finally {
    await env.teardown();
  }
}, 60_000);
