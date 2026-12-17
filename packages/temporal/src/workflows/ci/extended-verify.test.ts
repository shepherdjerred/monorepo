import { describe, expect, test } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { WorkflowFailedError } from "@temporalio/client";
import { ApplicationFailure } from "@temporalio/common";
import { historyFromJSON } from "@temporalio/common/proto-utils";
import { runWorkflowWithActivityWorker } from "#workflows/test-support.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type {
  CiExtendedVerifyInput,
  CiExtendedVerifyResult,
  ExtendedVerifyEvidence,
  ExtendedVerifyReceipt,
  ExtendedVerifyRequest,
  ExtendedVerifySubmission,
} from "#shared/ci-extended-verify.ts";
import { CI_EXTENDED_VERIFY_SCHEDULE } from "#schedules/ci/extended-verify-schedule.ts";
import { createCiExtendedVerifyReportActivities } from "#activities/maintenance/ci-extended-verify/report.ts";
import { nightMarker } from "#activities/maintenance/ci-extended-verify/report-format.ts";
import { NIGHT_26758 } from "#activities/maintenance/ci-extended-verify/fixtures/night-26758.ts";
import {
  ADOPTED_AI_1730,
  fakeStreakTracker,
  type FakeStreakIssue,
} from "#activities/maintenance/ci-extended-verify/fixtures/fake-streak-tracker.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";
import failureBeforeOwner from "./fixtures/ci-extended-verify-before-owner-failure.history.json" with { type: "json" };
import successBeforeOwner from "./fixtures/ci-extended-verify-before-owner-success.history.json" with { type: "json" };

const workflowPath = new URL("../index.ts", import.meta.url).pathname;
const source = "a".repeat(40);
const url = "https://woodpecker.sjer.red/repos/1/pipeline/77";
const OWNER_PATCH = "ci-extended-verify-owner-v1";
const receipt = (
  status: string,
  workflows: ExtendedVerifyReceipt["workflows"] = [
    { name: "verify-extended", state: status },
    { name: "paper-smoke-nightly", state: status },
    { name: "verify-coverage-nightly", state: status },
    { name: "verify-browser-coverage-nightly", state: status },
    { name: "scout-design-audit-nightly", state: status },
  ],
): ExtendedVerifyReceipt => ({
  number: 77,
  url,
  commit: "b".repeat(40),
  status,
  workflows,
});

/** Night 26758's evidence, renumbered to the scenario's pipeline. */
function evidenceFor(green: boolean): ExtendedVerifyEvidence {
  return {
    ...NIGHT_26758,
    night: {
      ...NIGHT_26758.night,
      pipeline: 77,
      url,
      source,
      status: green ? "success" : "failure",
    },
    findings: green ? [] : NIGHT_26758.findings,
  };
}

type Run = {
  input?: CiExtendedVerifyInput;
  selected?: (string | null)[];
  submissions?: (ExtendedVerifySubmission | Error)[];
  readBack?: ExtendedVerifyReceipt | null;
  /** Polls in order; the last one repeats once the list runs out. */
  polls: ExtendedVerifyReceipt[];
  evidenceFails?: boolean;
};

async function runNight(
  environment: TestWorkflowEnvironment,
  tracker: ReturnType<typeof fakeStreakTracker>,
  run: Run,
) {
  const requests: ExtendedVerifyRequest[] = [];
  const polls = [...run.polls];
  const selected = [...(run.selected ?? [])];
  const submissions = [...(run.submissions ?? [])];
  let described = 0;
  const workflowId = `extended-verify-${crypto.randomUUID()}`;
  const outcome = await runWorkflowWithActivityWorker(environment, {
    workflowPath,
    activityTaskQueue: TASK_QUEUES.REPO_AUTOMATION,
    activities: {
      selectExtendedVerifySource: () =>
        Promise.resolve(selected.length === 0 ? source : selected.shift()),
      submitExtendedVerify: (request: ExtendedVerifyRequest) => {
        requests.push(request);
        const next = submissions.shift();
        if (next === undefined) throw new Error("Unexpected extra submission");
        if (next instanceof Error) throw next;
        return Promise.resolve(next);
      },
      findExtendedVerifyReceipt: () => Promise.resolve(run.readBack ?? null),
      describeExtendedVerify: () => {
        described++;
        const next = polls.length > 1 ? polls.shift() : polls[0];
        if (next === undefined) throw new Error("Unexpected extra poll");
        return Promise.resolve(next);
      },
      collectExtendedVerifyEvidence: ({ green }: { green: boolean }) => {
        if (run.evidenceFails === true)
          throw ApplicationFailure.nonRetryable("Woodpecker logs HTTP 503");
        return Promise.resolve(evidenceFor(green));
      },
    },
    otherActivityWorkers: [
      {
        taskQueue: TASK_QUEUES.INFRA,
        activities: createCiExtendedVerifyReportActivities(
          () => tracker.tracker,
        ),
      },
    ],
    execute: () =>
      environment.client.workflow.execute<
        (input?: CiExtendedVerifyInput) => Promise<CiExtendedVerifyResult>
      >("runCiExtendedVerifyWorkflow", {
        workflowId,
        taskQueue: TASK_QUEUES.WORKFLOWS,
        workflowExecutionTimeout: "7 hours",
        args: run.input === undefined ? [] : [run.input],
      }),
  }).then(
    (result) => ({ result, failure: undefined }),
    (error: unknown) => {
      if (!(error instanceof WorkflowFailedError)) throw error;
      return { result: undefined, failure: error.cause };
    },
  );
  const handle = environment.client.workflow.getHandle(workflowId);
  const history = await handle.fetchHistory();
  await Worker.runReplayHistory(
    { workflowBundle: await workflowBundleFor(workflowPath) },
    history,
  );
  const description = await handle.describe();
  return {
    ...outcome,
    requests,
    described,
    memo: description.memo?.["ciExtendedVerify"],
  };
}

async function withEnvironment(
  body: (environment: TestWorkflowEnvironment) => Promise<void>,
) {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  try {
    await body(environment);
  } finally {
    await environment.teardown();
  }
}

type Scenario = Run & {
  name: string;
  /** The exact result, with asymmetric matchers, or a failure message fragment. */
  expected: { result: Record<string, unknown> } | { failure: string };
  submitted: number;
  described: number;
};

const scenarios: Scenario[] = [
  {
    name: "a green pipeline verifies the selected source after one deferral",
    submissions: [
      { kind: "deferred", reason: "canary active" },
      { kind: "submitted", receipt: receipt("created") },
    ],
    polls: [receipt("running"), receipt("success")],
    expected: {
      result: {
        outcome: "verified",
        pipeline: 77,
        url,
        commit: source,
        durationMs: expect.any(Number),
      },
    },
    submitted: 2,
    described: 2,
  },
  {
    name: "a superseded source ends skipped, not failed",
    submissions: [{ kind: "submitted", receipt: receipt("running") }],
    polls: [
      receipt("success", [{ name: "extended-superseded", state: "success" }]),
    ],
    expected: {
      result: {
        outcome: "skipped",
        reason: "superseded",
        detail: expect.stringContaining(url),
      },
    },
    submitted: 1,
    described: 1,
  },
  {
    name: "a red pipeline fails the Workflow with the selected source SHA and pipeline URL",
    submissions: [{ kind: "submitted", receipt: receipt("running") }],
    polls: [receipt("failure")],
    expected: {
      failure: `ended failure at ${"a".repeat(12)} (verify-extended=failure, paper-smoke-nightly=failure, verify-coverage-nightly=failure, verify-browser-coverage-nightly=failure, scout-design-audit-nightly=failure): ${url}`,
    },
    submitted: 1,
    described: 1,
  },
  {
    name: "the dispatch flag off ends skipped without polling",
    submissions: [{ kind: "skipped", reason: "disabled" }],
    polls: [],
    expected: {
      result: {
        outcome: "skipped",
        reason: "disabled",
        detail: "ci-extended-verify-dispatch-enabled is off",
      },
    },
    submitted: 1,
    described: 0,
  },
  {
    name: "no verified main build ends skipped before any write",
    selected: [null],
    polls: [],
    expected: {
      result: {
        outcome: "skipped",
        reason: "no-verified-source",
        detail: "no complete main build to verify",
      },
    },
    submitted: 0,
    described: 0,
  },
  {
    name: "an ambiguous write is read back by request ID, never repeated",
    submissions: [new Error("Response lost after POST")],
    readBack: receipt("running"),
    polls: [receipt("success")],
    expected: {
      result: {
        outcome: "verified",
        pipeline: 77,
        url,
        commit: source,
        durationMs: expect.any(Number),
      },
    },
    submitted: 1,
    described: 1,
  },
  {
    name: "an ambiguous write with no receipt fails for operator review",
    submissions: [new Error("Response lost after POST")],
    readBack: null,
    polls: [],
    expected: { failure: "left no pipeline receipt: Response lost after POST" },
    submitted: 1,
    described: 0,
  },
];

/** An open streak issue that already reported the night before pipeline 77. */
const STREAK_SINCE_76: FakeStreakIssue = {
  identifier: "AI-5001",
  number: 5001,
  title: "Nightly extended CI is red since 2026-12-15",
  description: `Red at pipeline 76.\n\n${nightMarker(76, "red")}`,
  labels: ["nightly-extended-red", "Bug"],
  open: true,
  comments: [],
};
const redNight: Run = {
  submissions: [{ kind: "submitted", receipt: receipt("running") }],
  polls: [receipt("failure")],
};

describe("CI extended verify Workflow", () => {
  test("nightly declaration is paused, SKIP and credentialless on the Workflow queue", () => {
    expect(CI_EXTENDED_VERIFY_SCHEDULE).toMatchObject({
      namespace: "prod",
      id: "ci-extended-verify-nightly",
      workflowType: "runCiExtendedVerifyWorkflow",
      taskQueue: TASK_QUEUES.WORKFLOWS,
      overlap: "SKIP",
      timing: { expression: "0 2 * * *", timezone: "America/Los_Angeles" },
      workflowExecutionTimeout: "7 hours",
      initialPauseNote:
        "Awaiting 100% candidate traffic for runCiExtendedVerifyWorkflow; stable workers do not register this Workflow",
    });
    expect(CI_EXTENDED_VERIFY_SCHEDULE.requiredEnvironment).toBeUndefined();
    expect(CI_EXTENDED_VERIFY_SCHEDULE.catchupWindow).toBeUndefined();
  });

  test.each(scenarios)(
    "$name",
    async (scenario) => {
      await withEnvironment(async (environment) => {
        const night = await runNight(
          environment,
          fakeStreakTracker(),
          scenario,
        );
        if ("failure" in scenario.expected) {
          expect(night.failure?.message).toContain(scenario.expected.failure);
          expect(night.failure).toMatchObject({ nonRetryable: true });
        } else {
          expect(night).toMatchObject({ result: scenario.expected.result });
        }
        expect(night.requests).toHaveLength(scenario.submitted);
        expect(
          new Set(night.requests.map((request) => request.requestId)).size,
        ).toBe(Math.min(1, scenario.submitted));
        for (const request of night.requests)
          expect(request.source).toBe(source);
        expect(night.described).toBe(scenario.described);
        expect(night.memo).toMatchObject({
          requestId: night.requests[0]?.requestId ?? expect.any(String),
          observation: expect.any(String),
        });
      });
    },
    60_000,
  );
});

describe("a red night has an owner", () => {
  test("a pipeline still running at the deadline ends as an explicit, reported starved failure", async () => {
    await withEnvironment(async (environment) => {
      const tracker = fakeStreakTracker();
      const night = await runNight(environment, tracker, {
        submissions: [{ kind: "submitted", receipt: receipt("pending") }],
        polls: [receipt("running")],
      });
      expect(night.failure).toMatchObject({
        message: `Extended verify pipeline 77 did not finish within 5 hours of submission (status running): ${url}`,
        type: "CiExtendedVerifyStarved",
        nonRetryable: true,
      });
      // Two-minute polls for five hours, then the Workflow stops waiting.
      expect(night.described).toBe(150);
      expect(night.memo).toMatchObject({
        outcome: "starved",
        report: { action: "created", issue: "AI-5001" },
      });
      expect(tracker.issues).toHaveLength(1);
      expect(tracker.issues[0]?.description).toContain(
        "**Starved:** the pipeline was still `running` 5 hours after submission",
      );
    });
  }, 120_000);

  test("the first red night creates the streak issue, then fails as before", async () => {
    await withEnvironment(async (environment) => {
      const tracker = fakeStreakTracker();
      const night = await runNight(environment, tracker, redNight);
      expect(night.failure).toMatchObject({
        type: "CiExtendedVerifyRed",
        nonRetryable: true,
      });
      expect(night.failure?.message).toContain(
        "Extended verify pipeline 77 ended failure",
      );
      expect(night.memo).toMatchObject({
        outcome: "red",
        report: { action: "created", issue: "AI-5001" },
      });
      expect(tracker.issues).toHaveLength(1);
      expect(tracker.issues[0]?.description).toContain(nightMarker(77, "red"));
    });
  }, 60_000);

  test("a second red night comments once on the open issue and creates none", async () => {
    await withEnvironment(async (environment) => {
      const tracker = fakeStreakTracker([STREAK_SINCE_76]);
      const night = await runNight(environment, tracker, redNight);
      expect(night.memo).toMatchObject({
        report: { action: "commented", issue: "AI-5001" },
      });
      expect(tracker.issues).toHaveLength(1);
      expect(tracker.issues[0]?.comments).toHaveLength(1);
      expect(tracker.issues[0]?.comments[0]).toContain(
        "Streak: 2 nights recorded on this issue: 2 red, 0 starved.",
      );
    });
  }, 60_000);

  test("a retried report after a lost response posts no duplicate comment", async () => {
    await withEnvironment(async (environment) => {
      const tracker = fakeStreakTracker([ADOPTED_AI_1730]);
      tracker.loseNextResponse();
      const night = await runNight(environment, tracker, redNight);
      expect(night.memo).toMatchObject({
        report: { action: "already-reported", issue: "AI-1730" },
      });
      expect(tracker.issues).toHaveLength(1);
      expect(tracker.issues[0]?.comments).toHaveLength(1);
    });
  }, 60_000);

  test("the first green night closes the streak issue and still verifies", async () => {
    await withEnvironment(async (environment) => {
      const tracker = fakeStreakTracker([STREAK_SINCE_76]);
      const night = await runNight(environment, tracker, {
        submissions: [{ kind: "submitted", receipt: receipt("running") }],
        polls: [receipt("success")],
      });
      expect(night).toMatchObject({ result: { outcome: "verified" } });
      expect(night.memo).toMatchObject({
        outcome: "green",
        report: { action: "closed", issue: "AI-5001" },
      });
      expect(tracker.issues[0]).toMatchObject({ open: false });
      expect(tracker.issues[0]?.comments[0]).toContain(
        "Green at pipeline [77]",
      );
    });
  }, 60_000);

  test("a failed report never changes the night's verdict", async () => {
    await withEnvironment(async (environment) => {
      const tracker = fakeStreakTracker();
      const night = await runNight(environment, tracker, {
        ...redNight,
        evidenceFails: true,
      });
      expect(night.failure?.message).toContain(
        "Extended verify pipeline 77 ended failure",
      );
      expect(night.memo).toMatchObject({
        report: { action: "failed", detail: "Woodpecker logs HTTP 503" },
      });
      expect(tracker.issues).toHaveLength(0);
    });
  }, 60_000);

  test("reportPipeline reports an existing pipeline without submitting, once", async () => {
    await withEnvironment(async (environment) => {
      const tracker = fakeStreakTracker([ADOPTED_AI_1730]);
      const replay: Run = {
        input: { reportPipeline: 77 },
        polls: [receipt("failure")],
      };
      const first = await runNight(environment, tracker, replay);
      expect(first.result).toEqual({
        outcome: "reported",
        pipeline: 77,
        url,
        verdict: "red",
        report: { action: "commented", issue: "AI-1730" },
      });
      expect(first.requests).toHaveLength(0);
      const second = await runNight(environment, tracker, replay);
      expect(second.result).toMatchObject({
        report: { action: "already-reported", issue: "AI-1730" },
      });
      expect(tracker.issues).toHaveLength(1);
      expect(tracker.issues[0]?.comments).toHaveLength(1);
    });
  }, 60_000);

  // The fixtures are histories main's pre-patch Workflow produced, so they must
  // agree with today's green definition (`CI_EXTENDED_REQUIRED_WORKFLOWS`): a
  // green fixture missing a required workflow is no longer green, and replay
  // diverges. To re-record, copy the pre-patch `extended-verify.ts` and
  // `shared/ci-extended-verify.ts` (`git show <pre-patch main>:...`) into a
  // temporary directory here, point the copy's shared import at its sibling,
  // run it in `TestWorkflowEnvironment.createTimeSkipping()` with a 4-hour
  // execution timeout and no input (source `a`×40; receipt 77 at commit `b`×40
  // listing every required workflow, submitted `created`, then polled
  // `running` and `success` or `failure`), and write each history with
  // `historyToJSON`, pretty-printed. Delete the temporary directory afterwards.
  test.each([
    { night: "red", history: failureBeforeOwner },
    { night: "green", history: successBeforeOwner },
  ])(
    "a $night night recorded before the owner patch replays unchanged",
    async ({ history }) => {
      const recorded = historyFromJSON(history);
      expect(JSON.stringify(recorded)).not.toContain(OWNER_PATCH);
      await Worker.runReplayHistory(
        { workflowBundle: await workflowBundleFor(workflowPath) },
        recorded,
      );
    },
    60_000,
  );
});
