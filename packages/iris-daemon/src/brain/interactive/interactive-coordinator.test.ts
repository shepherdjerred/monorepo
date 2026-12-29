import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import type { QuestionItem } from "@shepherdjerred/iris-protocol/interactive";
import { afterEach, describe, expect, test } from "vitest";
import { FreeHandGatewayRunner } from "#src/brain/agent-runner.ts";
import { InteractiveCoordinator } from "#src/brain/interactive/interactive-coordinator.ts";
import { ensureIrisDirectories, loadDaemonConfig } from "#src/config/paths.ts";
import { ApprovalBroker } from "#src/node/approval-broker.ts";
import { LocalJobsSeatbeltTarget } from "#src/node/seatbelt-target.ts";
import { irisTrpc } from "#src/server/router-helpers.ts";
import { createIrisRouter } from "#src/server/router.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

const SAMPLE_QUESTIONS: readonly QuestionItem[] = [
  {
    id: "q1",
    question: "Which target should we deploy first?",
    multiSelect: false,
    allowOther: true,
    options: [
      { id: "staging", label: "Staging", recommended: true },
      { id: "prod", label: "Production", recommended: false },
    ],
  },
];

const createTestCaller = irisTrpc.createCallerFactory(createIrisRouter());

async function withHarness<T>(
  fn: (harness: {
    readonly store: FileSqliteSessionStore;
    readonly runner: FreeHandGatewayRunner;
    readonly makeCaller: () => ReturnType<typeof createTestCaller>;
  }) => Promise<T>,
): Promise<T> {
  const irisHome = await mkdtemp(
    path.join(os.tmpdir(), "iris-interactive-test-"),
  );
  tempDirs.push(irisHome);
  const config = await loadDaemonConfig({ irisHome, fixtureMode: true });
  await ensureIrisDirectories(config);
  const store = new FileSqliteSessionStore(config);
  await store.initialize();
  const target = new LocalJobsSeatbeltTarget(config);
  const runner = new FreeHandGatewayRunner({ config, store, target });
  const makeCaller = () =>
    createTestCaller({
      config,
      store,
      runner,
      broker: new ApprovalBroker({ config, store }),
    });
  try {
    return await fn({ store, runner, makeCaller });
  } finally {
    await runner.interactive.cancelSession(store, "home", "cleanup");
    store.close();
  }
}

function waitForEvent(
  store: FileSqliteSessionStore,
  sessionId: string,
  eventType: StreamEvent["type"],
): Promise<StreamEvent> {
  return new Promise((resolve) => {
    const unsubscribe = store.subscribe(sessionId, (event) => {
      if (event.type !== eventType) return;
      unsubscribe();
      resolve(event);
    });
  });
}

describe("InteractiveCoordinator questions", () => {
  test("askQuestion resolves answered and emits question_requested + question_answered", () =>
    withHarness(async ({ store }) => {
      const coordinator = new InteractiveCoordinator();
      const askPromise = coordinator.askQuestion({
        store,
        sessionId: "home",
        streamId: "run-1",
        toolCallId: "tc-1",
        title: "Deploy target",
        questions: SAMPLE_QUESTIONS,
      });

      const pending = coordinator.getPendingQuestion("home");
      expect(pending?.title).toBe("Deploy target");
      expect(pending?.id).toMatch(/^q-/u);
      expect(
        await coordinator.answerQuestion(store, {
          sessionId: "home",
          questionId: "q-wrong",
          skipped: false,
          answers: [],
        }),
      ).toEqual({ ok: false });

      const answers = [
        {
          questionId: "q1",
          selectedOptionIds: ["staging"],
          otherText: "canary",
        },
      ];
      expect(
        await coordinator.answerQuestion(store, {
          sessionId: "home",
          questionId: pending?.id ?? "",
          skipped: false,
          answers,
        }),
      ).toEqual({ ok: true });
      expect(coordinator.getPendingQuestion("home")).toBeNull();
      expect(await askPromise).toEqual({ status: "answered", answers });
      const events = await store.readEventsAfter("home", 0);
      expect(events.map((evt) => evt.type)).toEqual([
        "question_requested",
        "question_answered",
      ]);
    }));

  test("askQuestion resolves skipped when user skips", () =>
    withHarness(async ({ store }) => {
      const coordinator = new InteractiveCoordinator();
      const askPromise = coordinator.askQuestion({
        store,
        sessionId: "home",
        streamId: "run-2",
        toolCallId: "tc-2",
        questions: SAMPLE_QUESTIONS,
      });

      const pending = coordinator.getPendingQuestion("home");
      expect(
        await coordinator.answerQuestion(store, {
          sessionId: "home",
          questionId: pending?.id ?? "",
          skipped: true,
          answers: [{ questionId: "q1", selectedOptionIds: ["staging"] }],
        }),
      ).toEqual({ ok: true });
      expect(await askPromise).toEqual({ status: "skipped" });

      const events = await store.readEventsAfter("home", 0);
      const answered = events.find((evt) => evt.type === "question_answered");
      expect(answered).toMatchObject({
        type: "question_answered",
        skipped: true,
        answers: [],
      });
    }));

  test("askQuestion appends question_answered cleanup event on steer cancel and signal abort", () =>
    withHarness(async ({ store }) => {
      const coordinator = new InteractiveCoordinator();
      const steerPromise = coordinator.askQuestion({
        store,
        sessionId: "home",
        streamId: "run-3",
        toolCallId: "tc-3",
        questions: SAMPLE_QUESTIONS,
      });
      const firstId = coordinator.getPendingQuestion("home")?.id;

      await coordinator.cancelSession(store, "home", "steer");
      expect(coordinator.getPendingQuestion("home")).toBeNull();
      expect(await steerPromise).toEqual({
        status: "cancelled",
        reason: "steer",
      });

      const controller = new AbortController();
      const abortPromise = coordinator.askQuestion({
        store,
        sessionId: "home",
        streamId: "run-4",
        toolCallId: "tc-4",
        questions: SAMPLE_QUESTIONS,
        signal: controller.signal,
      });
      const secondId = coordinator.getPendingQuestion("home")?.id;
      controller.abort("user_stop");
      expect(await abortPromise).toEqual({
        status: "cancelled",
        reason: "user_stop",
      });
      expect(coordinator.getPendingQuestion("home")).toBeNull();

      const events = await store.readEventsAfter("home", 0);
      const cleanup = events.filter((evt) => evt.type === "question_answered");
      expect(cleanup).toEqual([
        expect.objectContaining({
          questionId: firstId,
          skipped: true,
          answers: [],
        }),
        expect.objectContaining({
          questionId: secondId,
          skipped: true,
          answers: [],
        }),
      ]);
    }));
});

describe("InteractiveCoordinator plans & tRPC integration", () => {
  test("updatePlan persists plan.json + plan.md, reuses active id, and readPersistedPlan handles valid/corrupt files", () =>
    withHarness(async ({ store }) => {
      const coordinator = new InteractiveCoordinator();
      const sessionDir = store.getSessionDir("home");
      expect(await coordinator.readPersistedPlan(sessionDir)).toBeNull();

      const first = await coordinator.updatePlan({
        store,
        sessionId: "home",
        streamId: "run-p1",
        title: "Ship Interactive Tools",
        summary: "Add ask_user and update_plan",
        steps: [
          { id: "s1", title: "Wire protocol", status: "done" },
          {
            id: "s2",
            title: "Build coordinator",
            status: "in_progress",
            note: "implementing",
          },
          { id: "s3", title: "Run tests", status: "pending" },
        ],
      });
      expect(first.status).toBe("updated");
      expect(first.plan.status).toBe("active");

      const scratchDir = store.getSessionScratchDir("home");
      const rawJson = await readFile(
        path.join(scratchDir, "plan.json"),
        "utf8",
      );
      const rawMd = await readFile(path.join(scratchDir, "plan.md"), "utf8");
      expect(JSON.parse(rawJson)).toEqual(first.plan);
      expect(rawMd).toContain("# Ship Interactive Tools");
      expect(rawMd).toContain("- [x] Wire protocol");
      expect(rawMd).toContain("- [~] Build coordinator — implementing");
      expect(rawMd).toContain("- [ ] Run tests");
      expect(await coordinator.readPersistedPlan(sessionDir)).toEqual(
        first.plan,
      );

      const completed = await coordinator.updatePlan({
        store,
        sessionId: "home",
        streamId: "run-p1",
        title: "Ship Interactive Tools",
        steps: [
          { id: "s1", title: "Wire protocol", status: "done" },
          { id: "s2", title: "Build coordinator", status: "done" },
          { id: "s3", title: "Run tests", status: "skipped" },
        ],
      });
      expect(completed.plan.id).toBe(first.plan.id);
      expect(completed.plan.status).toBe("completed");

      await writeFile(path.join(scratchDir, "plan.json"), "{corrupt", "utf8");
      expect(await coordinator.readPersistedPlan(sessionDir)).toBeNull();
    }));

  test("updatePlan with awaitApproval supports editedSteps + approve and reject with comment", () =>
    withHarness(async ({ store, runner, makeCaller }) => {
      const caller = makeCaller();
      const firstReady = waitForEvent(store, "home", "plan_updated");
      const approvePromise = runner.interactive.updatePlan({
        store,
        sessionId: "home",
        streamId: "run-p2",
        title: "Refactor Router",
        steps: [
          {
            id: "s1",
            title: "Audit routes",
            status: "in_progress",
            note: "half done",
          },
          { id: "s2", title: "Delete legacy endpoint", status: "pending" },
        ],
        awaitApproval: true,
      });
      await firstReady;

      const initialState = await caller.sessions.get({ sessionId: "home" });
      expect(initialState.plan?.status).toBe("awaiting_approval");
      expect(
        await caller.sessions.respondPlan({
          sessionId: "home",
          planId: initialState.plan?.id ?? "",
          action: "approve",
          editedSteps: [
            { id: "s1", title: "Audit all tRPC routes" },
            { id: "s3", title: "Add regression tests" },
          ],
          comment: "Skip deletion, add tests instead",
        }),
      ).toEqual({ ok: true });

      const approved = await approvePromise;
      expect(approved).toMatchObject({
        status: "approved",
        comment: "Skip deletion, add tests instead",
      });
      expect(approved.plan.status).toBe("approved");
      expect(approved.plan.steps).toEqual([
        {
          id: "s1",
          title: "Audit all tRPC routes",
          status: "in_progress",
          note: "half done",
        },
        { id: "s3", title: "Add regression tests", status: "pending" },
      ]);

      const secondReady = waitForEvent(store, "home", "plan_updated");
      const rejectPromise = runner.interactive.updatePlan({
        store,
        sessionId: "home",
        streamId: "run-p3",
        title: "Risky Migration",
        steps: [{ id: "m1", title: "Drop table", status: "pending" }],
        awaitApproval: true,
      });
      await secondReady;
      const awaitingReject = await caller.sessions.get({ sessionId: "home" });
      expect(
        await caller.sessions.respondPlan({
          sessionId: "home",
          planId: awaitingReject.plan?.id ?? "",
          action: "reject",
          comment: "Do a zero-downtime migration instead",
        }),
      ).toEqual({ ok: true });

      const rejected = await rejectPromise;
      expect(rejected).toMatchObject({
        status: "rejected",
        comment: "Do a zero-downtime migration instead",
      });
      expect(rejected.plan.status).toBe("cancelled");
      const events = await store.readEventsAfter("home", 0);
      const responded = events.filter((evt) => evt.type === "plan_responded");
      expect(responded).toHaveLength(2);
    }));

  test("sessions.get exposes pendingQuestion and sessions.answerQuestion resolves it", () =>
    withHarness(async ({ store, runner, makeCaller }) => {
      const caller = makeCaller();
      const askPromise = runner.interactive.askQuestion({
        store,
        sessionId: "home",
        streamId: "run-trpc",
        toolCallId: "tc-trpc",
        questions: SAMPLE_QUESTIONS,
      });
      const snap = await caller.sessions.get({ sessionId: "home" });
      expect(snap.pendingQuestion?.toolCallId).toBe("tc-trpc");
      expect(
        await caller.sessions.answerQuestion({
          sessionId: "home",
          questionId: snap.pendingQuestion?.id ?? "",
          skipped: false,
          answers: [{ questionId: "q1", selectedOptionIds: ["prod"] }],
        }),
      ).toEqual({ ok: true });
      expect(await askPromise).toEqual({
        status: "answered",
        answers: [{ questionId: "q1", selectedOptionIds: ["prod"] }],
      });
      const after = await caller.sessions.get({ sessionId: "home" });
      expect(after.pendingQuestion).toBeNull();
    }));
});
