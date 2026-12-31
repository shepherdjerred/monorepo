import type {
  PendingQuestion,
  ResearchWorkerState,
  SessionPlan,
} from "@shepherdjerred/iris-protocol/interactive";
import type { IrisMessage } from "@shepherdjerred/iris-protocol/messages";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import {
  buildPlanRespondPayload,
  buildQuestionAnswers,
  countDonePlanSteps,
  havePlanStepsChanged,
  isQuestionDraftAnswered,
  selectSingleOption,
  toggleMultiOption,
  updateOtherText,
} from "#src/features/chat/interactive/interactive-helpers.ts";
import { PlanApprovalEditor } from "#src/features/chat/interactive/plan-approval-editor.tsx";
import { PlanReviewCard } from "#src/features/chat/interactive/plan-review-card.tsx";
import { PlanStateStrip } from "#src/features/chat/interactive/plan-state-strip.tsx";
import { QuestionCard } from "#src/features/chat/interactive/question-card.tsx";
import { computeStatusLabel } from "#src/features/chat/format/chat-status.ts";
import { SessionStreamStore } from "#src/sync/stream-store.ts";

const noop = () => {
  /* no-op */
};

const TS = "2026-12-29T00:00:00.000Z";
const render = renderToStaticMarkup;

function makeSingleQuestion(
  overrides: Partial<PendingQuestion> = {},
): PendingQuestion {
  return {
    id: "q-1",
    sessionId: "topic-1",
    toolCallId: "tc-1",
    title: "Deploy target",
    createdAt: TS,
    questions: [
      {
        id: "env",
        question: "Which environment should I deploy first?",
        multiSelect: false,
        allowOther: true,
        options: [
          {
            id: "staging",
            label: "Staging",
            description: "Verify migrations safely before production.",
            recommended: true,
          },
          {
            id: "prod",
            label: "Production",
            description: "Roll out immediately to live users.",
            recommended: false,
          },
        ],
      },
    ],
    ...overrides,
  };
}

function makePlan(overrides: Partial<SessionPlan> = {}): SessionPlan {
  return {
    id: "plan-1",
    title: "Refactor auth middleware",
    summary: "Split token verification from session lookup and add tests.",
    status: "active",
    updatedAt: TS,
    steps: [
      { id: "s1", title: "Extract JWT verifier", status: "done" },
      {
        id: "s2",
        title: "Add refresh rotation",
        status: "done",
        note: "Unit tested",
      },
      { id: "s3", title: "Wire middleware into router", status: "in_progress" },
      { id: "s4", title: "Verify staging", status: "pending" },
    ],
    ...overrides,
  };
}

function makeWorker(
  overrides: Partial<ResearchWorkerState> = {},
): ResearchWorkerState {
  return {
    id: "w-1",
    label: "Benchmark pricing tiers",
    modelId: "anthropic/claude-sonnet-4-6",
    status: "running",
    outFile: "research/workers/pricing.md",
    steps: 4,
    sourcesCount: 108,
    inputTokens: 12_400,
    outputTokens: 1800,
    startedAt: TS,
    ...overrides,
  };
}

function makeMessage(seq: number): IrisMessage {
  return {
    id: `m-${String(seq)}`,
    localKey: `m-${String(seq)}`,
    sessionId: "topic-1",
    parentMessageId: null,
    role: "assistant",
    source: "web",
    status: "complete",
    createdAt: TS,
    updatedAt: TS,
    seq,
    parts: [{ type: "text", partId: "t-0", text: "Hello", state: "done" }],
  };
}

describe("QuestionCard SSR and answer helpers", () => {
  test("renders unified numbered badges, recommended tag, custom input, and actions", () => {
    const html = render(
      createElement(QuestionCard, {
        sessionId: "topic-1",
        question: makeSingleQuestion(),
        onAnswer: noop,
      }),
    );
    expect(html).toContain("Deploy target");
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('role="radio"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain("iris-question-badge");
    expect(html).toContain("Recommended");
    expect(html).toContain("Verify migrations safely before production.");
    expect(html).toContain('placeholder="Or type a custom answer…"');
    expect(html).toContain('aria-label="Custom answer"');
    expect(html).toContain("Skip");
    expect(html).toContain("Submit");
    expect(html).toContain('type="submit"');
    expect(html).not.toContain("<kbd");
  });

  test("renders multi-question stepper pills showing one focused question with Next navigation", () => {
    const html = render(
      createElement(QuestionCard, {
        sessionId: "topic-1",
        onAnswer: noop,
        question: makeSingleQuestion({
          id: "q-2",
          title: undefined,
          questions: [
            {
              id: "targets",
              question: "Which platforms should be included?",
              multiSelect: true,
              allowOther: false,
              options: [
                { id: "web", label: "Web", recommended: true },
                { id: "ios", label: "iOS", recommended: false },
              ],
            },
            {
              id: "scope",
              question: "Rollout cadence?",
              multiSelect: false,
              allowOther: true,
              options: [
                { id: "now", label: "Immediate", recommended: false },
                { id: "canary", label: "Canary", recommended: true },
              ],
            },
          ],
        }),
      }),
    );
    expect(html).toContain("Iris needs your input");
    expect(html).toContain('aria-label="Question steps"');
    expect(html).toContain('aria-current="step"');
    expect(html).toContain("Which platforms should be included?");
    expect(html).not.toContain("Rollout cadence?");
    expect(html).toContain('role="checkbox"');
    expect(html).toContain("Select all that apply");
    expect(html).toContain(">Next<");
    expect(html).not.toContain(">Submit<");
  });

  test("handles single-select Other auto-selection and multi-select combination cleanly", () => {
    const singleItem = makeSingleQuestion().questions[0];
    expect(singleItem).toBeDefined();
    if (singleItem === undefined) return;
    let draft = selectSingleOption(undefined, "staging");
    expect(isQuestionDraftAnswered(singleItem, draft)).toBe(true);
    expect(buildQuestionAnswers([singleItem], { env: draft })).toEqual([
      { questionId: "env", selectedOptionIds: ["staging"] },
    ]);
    draft = updateOtherText(singleItem, draft, "  dev-sandbox  ");
    expect(draft).toEqual({
      selectedOptionIds: [],
      otherText: "  dev-sandbox  ",
      useOther: true,
    });
    expect(buildQuestionAnswers([singleItem], { env: draft })).toEqual([
      { questionId: "env", selectedOptionIds: [], otherText: "dev-sandbox" },
    ]);
    const multiItem = { ...singleItem, id: "multi", multiSelect: true };
    const multiDraft = updateOtherText(
      multiItem,
      toggleMultiOption(toggleMultiOption(undefined, "staging"), "prod"),
      "qa",
    );
    expect(buildQuestionAnswers([multiItem], { multi: multiDraft })).toEqual([
      {
        questionId: "multi",
        selectedOptionIds: ["staging", "prod"],
        otherText: "qa",
      },
    ]);
  });
});

describe("Unified PlanStateStrip & Docked PlanReviewCard", () => {
  test("renders unified hairline tray with inline research chip, tabular fraction, and bottom progress bar", () => {
    const html = render(
      createElement(PlanStateStrip, {
        plan: makePlan(),
        researchWorkers: [
          makeWorker({ id: "w-1", status: "running", sourcesCount: 108 }),
          makeWorker({ id: "w-2", status: "done", sourcesCount: 108 }),
        ],
        isWorkbenchOpen: true,
        onToggleWorkbench: noop,
        onInspectPlanFile: noop,
      }),
    );
    expect(html).toContain("iris-run-tray");
    expect(html).toContain("Refactor auth middleware");
    expect(html).toContain("1/2 workers · 216 sources");
    expect(html).toContain('aria-pressed="true"');
    expect(html).not.toContain("Open Workbench");
    expect(html).toContain("2 / 4");
    expect(html).toContain('<progress class="iris-run-tray-progress"');
    expect(html).toContain('value="2"');
    expect(html).toContain('max="4"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("View plan.md");
    expect(html).not.toContain("Extract JWT verifier");
  });

  test("hides top plan bar during awaiting_approval while keeping subtle research tray when workers exist", () => {
    const pending = makePlan({ status: "awaiting_approval" });
    expect(render(createElement(PlanStateStrip, { plan: pending }))).toBe("");
    const html = render(
      createElement(PlanStateStrip, {
        plan: pending,
        researchWorkers: [makeWorker({ id: "w-1", sourcesCount: 12 })],
        isWorkbenchOpen: false,
        onToggleWorkbench: noop,
      }),
    );
    expect(html).toContain("Research in progress");
    expect(html).toContain("1/1 workers · 12 sources");
    expect(html).toContain('aria-pressed="false"');
    expect(html).not.toContain("Refactor auth middleware");
  });

  test("renders read-first PlanReviewCard and inline PlanApprovalEditor", () => {
    const readHtml = render(
      createElement(PlanReviewCard, {
        sessionId: "topic-1",
        plan: makePlan({ status: "awaiting_approval" }),
        onRespond: noop,
      }),
    );
    expect(readHtml).toContain("Refactor auth middleware");
    expect(readHtml).toContain("Plan review");
    expect(readHtml).toContain("Edit steps");
    expect(readHtml).toContain("Extract JWT verifier");
    expect(readHtml).toContain("Unit tested");
    expect(readHtml).not.toContain('aria-label="Remove step 1"');
    expect(readHtml).not.toContain('placeholder="Describe this step…"');
    expect(readHtml).toContain('placeholder="Add a note or tweak (optional)…"');
    expect(readHtml).toContain("Request changes");
    expect(readHtml).toContain("Approve &amp; run");
    const editHtml = render(
      createElement(PlanApprovalEditor, {
        draftSteps: [
          { id: "s1", title: "Extract JWT verifier" },
          { id: "s2", title: "Add refresh rotation" },
        ],
        isPending: false,
        onUpdateStepTitle: noop,
        onRemoveStep: noop,
        onAddStep: noop,
      }),
    );
    expect(editHtml).toContain('value="Extract JWT verifier"');
    expect(editHtml).toContain('aria-label="Remove step 1"');
    expect(editHtml).toContain("Add step");
  });

  test("renders completed plan summary and builds trimmed response payloads", () => {
    const doneSteps = [
      { id: "s1", title: "One", status: "done" as const },
      { id: "s2", title: "Two", status: "done" as const },
    ];
    const html = render(
      createElement(PlanStateStrip, {
        plan: makePlan({ status: "completed", steps: doneSteps }),
      }),
    );
    expect(countDonePlanSteps(doneSteps)).toBe(2);
    expect(html).toContain("2 / 2");
    expect(html).toContain('data-status="completed"');
    expect(html).not.toContain("Approve &amp; run");

    const plan = makePlan({ status: "awaiting_approval" });
    const unchanged = plan.steps.map(({ id, title }) => ({ id, title }));
    expect(havePlanStepsChanged(plan.steps, unchanged)).toBe(false);
    expect(
      buildPlanRespondPayload({
        sessionId: "topic-1",
        plan,
        action: "approve",
        draftSteps: unchanged,
        comment: "   ",
      }),
    ).toEqual({ sessionId: "topic-1", planId: "plan-1", action: "approve" });
    const modified = [
      ...unchanged.slice(0, 1),
      { id: "s2", title: "  Add rotating refresh tokens  " },
    ];
    expect(havePlanStepsChanged(plan.steps, modified)).toBe(true);
    const payload = buildPlanRespondPayload({
      sessionId: "topic-1",
      plan,
      action: "approve",
      draftSteps: modified,
      comment: "  Keep rollback simple ",
    });
    expect(payload).toEqual({
      sessionId: "topic-1",
      planId: "plan-1",
      action: "approve",
      editedSteps: [
        { id: "s1", title: "Extract JWT verifier" },
        { id: "s2", title: "Add rotating refresh tokens" },
      ],
      comment: "Keep rollback simple",
    });
  });
});

describe("SessionStreamStore hydration and status banners for interactive state", () => {
  test("hydrates pendingQuestion and plan and preserves live values across stale refetches", () => {
    const store = new SessionStreamStore("topic-1");
    const messages = [makeMessage(1)];
    const base = { messages, activeStreamId: "run-1" };
    store.hydrate({
      ...base,
      highestSeq: 5,
      pendingQuestion: makeSingleQuestion(),
      plan: makePlan({ status: "awaiting_approval" }),
    });
    expect(store.getSnapshot().stream.pendingQuestion?.id).toBe("q-1");
    expect(store.getSnapshot().stream.plan?.id).toBe("plan-1");
    expect(computeStatusLabel(store.getSnapshot(), false)).toEqual({
      kind: "banner",
      label: "Waiting for your answer…",
    });
    store.hydrate({
      ...base,
      highestSeq: 3,
      pendingQuestion: null,
      plan: null,
    });
    expect(store.getSnapshot().stream.pendingQuestion?.id).toBe("q-1");
    expect(store.getSnapshot().stream.plan?.id).toBe("plan-1");
    store.pushStreamEvent({
      seq: 6,
      eventId: "e-6",
      sessionId: "topic-1",
      timestamp: TS,
      type: "question_answered",
      questionId: "q-1",
      skipped: false,
      answers: [{ questionId: "env", selectedOptionIds: ["staging"] }],
    });
    expect(store.getSnapshot().stream.pendingQuestion).toBeNull();
    expect(computeStatusLabel(store.getSnapshot(), false)).toEqual({
      kind: "banner",
      label: "Waiting for plan approval…",
    });
  });
});
