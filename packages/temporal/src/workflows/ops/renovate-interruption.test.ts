import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test, vi } from "vitest";
import { retryOnlyWhenInterrupted } from "#activities/renovate/retry/interruption.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { runRenovateProposalCanary } from "#workflows/index.ts";
import { runWorkflowWithActivityWorker } from "#workflows/test-support.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const workflowPath = new URL("../index.ts", import.meta.url).pathname;
const id = "a".repeat(64);
const baseSha = "b".repeat(40);
const diffSha256 = "c".repeat(64);
const ranked = { candidates: [{ id }], rankedBaseSha: baseSha };
const proposal = {
  outcome: "prepared",
  result: { candidateIds: [id], attemptedCandidateIds: [id], dispositions: [] },
  patch: "dependency patch\n",
  baseSha,
  changedFiles: ["package.json"],
  diffSha256,
  diffBytes: 17,
  pins: "Before and after pins",
};
const receipt = {
  version: 1,
  baseSha,
  diffSha256,
  verificationSha256: "d".repeat(64),
};

/** The failure Temporal's Core reports for an Activity its shutdown cut off. */
function workerShutdown() {
  return ApplicationFailure.retryable(
    "Worker is shutting down and this activity did not complete in time",
    "WorkerShutdown",
  );
}

async function runCanary(
  environment: TestWorkflowEnvironment,
  activities: {
    propose: () => Promise<unknown>;
    verify: () => Promise<unknown>;
  },
) {
  const workflowId = `test-renovate-interruption-${crypto.randomUUID()}`;
  const repoWorker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.REPO_AUTOMATION,
    activities: { loadRenovateProposalCanary: () => Promise.resolve(ranked) },
  });
  const verificationWorker = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.RENOVATE_VERIFICATION,
    activities: { verifyRenovateProposal: activities.verify },
  });
  const result: unknown = await repoWorker
    .runUntil(() =>
      verificationWorker.runUntil(() =>
        runWorkflowWithActivityWorker(environment, {
          activityTaskQueue: TASK_QUEUES.RENOVATE_PROPOSAL,
          workflowPath,
          activities: { proposeRenovateBundle: activities.propose },
          execute: () =>
            environment.client.workflow.execute(runRenovateProposalCanary, {
              args: [{ verify: true, candidateId: id }],
              taskQueue: TASK_QUEUES.WORKFLOWS,
              workflowId,
            }),
        }),
      ),
    )
    .catch((error: unknown) => error);
  return { result, workflowId };
}

test("proposal and verification each survive a redeploy, and histories with the old policy replay", async () => {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  try {
    const propose = vi
      .fn(() => Promise.resolve(proposal))
      .mockRejectedValueOnce(workerShutdown());
    const verify = vi
      .fn(() => Promise.resolve(receipt))
      .mockRejectedValueOnce(workerShutdown())
      .mockRejectedValueOnce(workerShutdown());
    const { result, workflowId } = await runCanary(environment, {
      propose,
      verify,
    });
    expect(result).toMatchObject({
      outcome: "verified",
      verification: receipt,
    });
    expect(propose).toHaveBeenCalledTimes(2);
    expect(verify).toHaveBeenCalledTimes(3);

    const history = await environment.client.workflow
      .getHandle(workflowId)
      .fetchHistory();
    let singleAttempts = 0;
    for (const event of history.events ?? []) {
      const policy = event.activityTaskScheduledEventAttributes?.retryPolicy;
      if (policy === undefined || policy === null) continue;
      policy.maximumAttempts = 1;
      singleAttempts += 1;
    }
    expect(singleAttempts).toBe(3);
    await Worker.runReplayHistory(
      { workflowBundle: await workflowBundleFor(workflowPath) },
      history,
    );
  } finally {
    await environment.teardown();
  }
}, 120_000);

test("bounds repeated proposal loss to two model turns and never retries a failed verification", async () => {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  try {
    const lost = vi.fn(() => Promise.reject(workerShutdown()));
    const unused = vi.fn(() => Promise.resolve(receipt));
    const first = await runCanary(environment, {
      propose: lost,
      verify: unused,
    });
    expect(first.result).toBeInstanceOf(Error);
    expect(lost).toHaveBeenCalledTimes(2);
    expect(unused).not.toHaveBeenCalled();

    const failed = vi.fn(() =>
      Promise.reject(
        ApplicationFailure.nonRetryable("Renovate verification Job failed"),
      ),
    );
    const second = await runCanary(environment, {
      propose: () => Promise.resolve(proposal),
      verify: failed,
    });
    expect(second.result).toBeInstanceOf(Error);
    expect(failed).toHaveBeenCalledTimes(1);
  } finally {
    await environment.teardown();
  }
}, 120_000);

test("a real worker shutdown hands the verification and its recorded Job to the next worker", async () => {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  try {
    const recordedJob = { name: "renovate-verify-recorded" };
    const verificationWorker = (verify: () => Promise<unknown>) =>
      Worker.create({
        connection: environment.nativeConnection,
        taskQueue: TASK_QUEUES.RENOVATE_VERIFICATION,
        activities: { verifyRenovateProposal: verify },
      });
    const outgoing = await verificationWorker(() =>
      retryOnlyWhenInterrupted(async () => {
        const context = Context.current();
        context.heartbeat(recordedJob);
        outgoing.shutdown();
        await context.cancelled.catch(() => {
          throw new Error("Kubernetes request aborted");
        });
      }),
    );
    const attempts: unknown[] = [];
    const repoWorker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.REPO_AUTOMATION,
      activities: { loadRenovateProposalCanary: () => Promise.resolve(ranked) },
    });
    const result = await repoWorker.runUntil(() =>
      runWorkflowWithActivityWorker(environment, {
        activityTaskQueue: TASK_QUEUES.RENOVATE_PROPOSAL,
        workflowPath,
        activities: { proposeRenovateBundle: () => Promise.resolve(proposal) },
        execute: async () => {
          const handle = await environment.client.workflow.start(
            runRenovateProposalCanary,
            {
              args: [{ verify: true, candidateId: id }],
              taskQueue: TASK_QUEUES.WORKFLOWS,
              workflowId: `test-renovate-redeploy-${crypto.randomUUID()}`,
            },
          );
          await outgoing.run();
          const incoming = await verificationWorker(() => {
            const { attempt, heartbeatDetails } = Context.current().info;
            attempts.push({ attempt, heartbeatDetails });
            return Promise.resolve(receipt);
          });
          return await incoming.runUntil(() => handle.result());
        },
      }),
    );
    expect(result).toMatchObject({
      outcome: "verified",
      verification: receipt,
    });
    expect(attempts).toEqual([{ attempt: 2, heartbeatDetails: recordedJob }]);
  } finally {
    await environment.teardown();
  }
}, 120_000);
