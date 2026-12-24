import { TestWorkflowEnvironment } from "@temporalio/testing";
import { ApplicationFailure } from "@temporalio/common";
import { Worker } from "@temporalio/worker";
import { expect, test, vi } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { runRenovateBundleDispatch } from "#workflows/index.ts";
import { runWorkflowWithActivityWorker } from "#workflows/test-support.ts";

const workflowPath = new URL("../index.ts", import.meta.url).pathname;
const baseSha = "a".repeat(40);
const first = { id: "b".repeat(64) };
const second = { id: "c".repeat(64) };
const ranked = { candidates: [first, second], rankedBaseSha: baseSha };
const changedFiles = ["package.json"];

function proposalFor(candidates: readonly { id: string }[]) {
  const candidateIds = candidates.map(({ id }) => id);
  const patch = `proposed patch for ${candidateIds.length.toString()} updates\n`;
  return {
    outcome: "prepared",
    patch,
    baseSha,
    changedFiles,
    diffSha256: candidates.length === 1 ? "d".repeat(64) : "e".repeat(64),
    diffBytes: Buffer.byteLength(patch),
    pins: "Before and after pins",
    result: {
      candidateIds,
      attemptedCandidateIds: candidateIds,
      dispositions: [],
    },
  };
}

test("retries a failing group with the highest-ranked candidate and publishes only its verified patch", async () => {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  const solo = proposalFor([first]);
  const receipt = {
    version: 1,
    baseSha,
    diffSha256: solo.diffSha256,
    verificationSha256: "f".repeat(64),
  };
  const finished = { outcome: "processed", result: solo.result };
  const finish = vi.fn((_input: unknown, _attempt: unknown) =>
    Promise.resolve(finished),
  );
  const workflowId = `test-renovate-dispatch-${crypto.randomUUID()}`;
  try {
    const repoWorker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.REPO_AUTOMATION,
      activities: {
        prepareIsolatedRenovateDispatch: () =>
          Promise.resolve({ outcome: "ready", input: ranked }),
        finishIsolatedRenovateDispatch: finish,
      },
    });
    const verificationWorker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.RENOVATE_VERIFICATION,
      activities: {
        verifyRenovateProposal(input: { candidateIds: string[] }) {
          if (input.candidateIds.length > 1)
            throw ApplicationFailure.nonRetryable(
              "Affected group checks failed.",
            );
          expect(input).toEqual({
            baseSha,
            patch: solo.patch,
            diffSha256: solo.diffSha256,
            changedFiles,
            candidateIds: [first.id],
            candidates: [first],
          });
          return Promise.resolve(receipt);
        },
      },
    });
    const result = await repoWorker.runUntil(() =>
      verificationWorker.runUntil(() =>
        runWorkflowWithActivityWorker(environment, {
          activityTaskQueue: TASK_QUEUES.RENOVATE_PROPOSAL,
          workflowPath,
          activities: {
            proposeRenovateBundle: (input: {
              candidates: { id: string }[];
              includePatch: boolean;
            }) => {
              expect(input.includePatch).toBe(true);
              return Promise.resolve(proposalFor(input.candidates));
            },
          },
          execute: () =>
            environment.client.workflow.execute(runRenovateBundleDispatch, {
              args: [{}],
              taskQueue: TASK_QUEUES.WORKFLOWS,
              workflowId,
            }),
        }),
      ),
    );
    expect(result).toEqual(finished);
    expect(finish).toHaveBeenCalledExactlyOnceWith(
      {},
      {
        result: {
          ...solo.result,
          attemptedCandidateIds: [first.id, second.id],
        },
        verified: {
          baseSha,
          patch: solo.patch,
          diffSha256: solo.diffSha256,
          changedFiles,
          pins: solo.pins,
          receipt,
        },
      },
    );
    const history = await environment.client.workflow
      .getHandle(workflowId)
      .fetchHistory();
    expect(
      history.events?.flatMap(
        (event) =>
          event.activityTaskScheduledEventAttributes?.activityType?.name ?? [],
      ),
    ).toEqual([
      "prepareIsolatedRenovateDispatch",
      "proposeRenovateBundle",
      "verifyRenovateProposal",
      "proposeRenovateBundle",
      "verifyRenovateProposal",
      "finishIsolatedRenovateDispatch",
    ]);
  } finally {
    await environment.teardown();
  }
}, 60_000);
