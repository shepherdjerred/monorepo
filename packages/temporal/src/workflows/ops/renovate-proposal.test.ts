import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { runRenovateProposalCanary } from "#workflows/index.ts";
import { runWorkflowWithActivityWorker } from "#workflows/test-support.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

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
    await Worker.runReplayHistory(
      { workflowBundle: await workflowBundleFor(workflowPath) },
      history,
    );
  } finally {
    await env.teardown();
  }
}, 60_000);

test("sends the requested candidate's exact proposal to the verifier and returns its receipt", async () => {
  const env = await TestWorkflowEnvironment.createTimeSkipping();
  const id = "a".repeat(64);
  const baseSha = "b".repeat(40);
  const diffSha256 = "c".repeat(64);
  const patch = "dependency patch\n";
  const changedFiles = ["package.json"];
  const candidate = { id };
  const ranked = { candidates: [candidate], rankedBaseSha: baseSha };
  const proposal = {
    outcome: "prepared",
    result: {
      candidateIds: [id],
      attemptedCandidateIds: [id],
      dispositions: [],
    },
    baseSha,
    changedFiles,
    diffSha256,
    diffBytes: Buffer.byteLength(patch),
    pins: "Before and after pins",
  };
  const verification = {
    version: 1,
    baseSha,
    diffSha256,
    verificationSha256: "d".repeat(64),
  };
  try {
    const repoWorker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: TASK_QUEUES.REPO_AUTOMATION,
      activities: {
        loadRenovateProposalCanary: (candidateId: unknown) => {
          expect(candidateId).toBe(id);
          return Promise.resolve(ranked);
        },
      },
    });
    const verificationWorker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: TASK_QUEUES.RENOVATE_VERIFICATION,
      activities: {
        verifyRenovateProposal: (input: unknown) => {
          expect(input).toEqual({
            baseSha,
            patch,
            diffSha256,
            changedFiles,
            candidateIds: [id],
            candidates: [candidate],
          });
          return Promise.resolve(verification);
        },
      },
    });
    const result = await repoWorker.runUntil(() =>
      verificationWorker.runUntil(() =>
        runWorkflowWithActivityWorker(env, {
          activityTaskQueue: TASK_QUEUES.RENOVATE_PROPOSAL,
          workflowPath,
          activities: {
            proposeRenovateBundle: (input: unknown) => {
              expect(input).toEqual({ ...ranked, includePatch: true });
              return Promise.resolve({ ...proposal, patch });
            },
          },
          execute: () =>
            env.client.workflow.execute(runRenovateProposalCanary, {
              args: [{ verify: true, candidateId: id }],
              taskQueue: TASK_QUEUES.WORKFLOWS,
              workflowId: `test-renovate-native-${crypto.randomUUID()}`,
            }),
        }),
      ),
    );
    expect(result).toEqual({ ...proposal, outcome: "verified", verification });
  } finally {
    await env.teardown();
  }
}, 60_000);
