import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import type {
  PlanEditedStep,
  PlanStep,
  PlanStepStatus,
  QuestionAnswerEntry,
  QuestionItem,
  RespondPlanInput,
  SessionPlan,
} from "@shepherdjerred/iris-protocol/interactive";
import type { SessionMeta } from "@shepherdjerred/iris-protocol/sessions";
import { announceStatus } from "#src/sync/announcer.ts";
import { maybeNotifyBackgroundEvent } from "#src/sync/notifications.ts";
import type { SessionStreamSnapshot } from "#src/sync/stream-store.ts";

export const MAX_PLAN_STEPS = 20;

export type QuestionDraft = {
  readonly selectedOptionIds: readonly string[];
  readonly otherText: string;
  readonly useOther: boolean;
};

export const EMPTY_QUESTION_DRAFT: QuestionDraft = {
  selectedOptionIds: [],
  otherText: "",
  useOther: false,
};

export function selectSingleOption(
  draft: QuestionDraft | undefined,
  optionId: string,
): QuestionDraft {
  return {
    selectedOptionIds: [optionId],
    otherText: draft?.otherText ?? "",
    useOther: false,
  };
}

export function toggleMultiOption(
  draft: QuestionDraft | undefined,
  optionId: string,
): QuestionDraft {
  const prev = draft?.selectedOptionIds ?? [];
  const nextIds = prev.includes(optionId)
    ? prev.filter((id) => id !== optionId)
    : [...prev, optionId];
  return {
    selectedOptionIds: nextIds,
    otherText: draft?.otherText ?? "",
    useOther: draft?.useOther ?? false,
  };
}

export function updateOtherText(
  item: QuestionItem,
  draft: QuestionDraft | undefined,
  text: string,
): QuestionDraft {
  const hasText = text.trim() !== "";
  if (!item.multiSelect) {
    return {
      selectedOptionIds: hasText ? [] : (draft?.selectedOptionIds ?? []),
      otherText: text,
      useOther: hasText,
    };
  }
  return {
    selectedOptionIds: draft?.selectedOptionIds ?? [],
    otherText: text,
    useOther: hasText,
  };
}

export function isQuestionDraftAnswered(
  item: QuestionItem,
  draft: QuestionDraft | undefined,
): boolean {
  if (draft === undefined) return false;
  if (draft.selectedOptionIds.length > 0) return true;
  if (!item.allowOther) return false;
  const trimmed = draft.otherText.trim();
  return item.multiSelect ? trimmed !== "" : draft.useOther && trimmed !== "";
}

export function buildQuestionAnswers(
  questions: readonly QuestionItem[],
  drafts: Readonly<Record<string, QuestionDraft>>,
): readonly QuestionAnswerEntry[] {
  return questions.map((item) => {
    const draft = drafts[item.id] ?? EMPTY_QUESTION_DRAFT;
    const trimmed = item.allowOther ? draft.otherText.trim() : "";
    const hasOther = trimmed !== "";
    if (hasOther && !item.multiSelect && draft.useOther) {
      return {
        questionId: item.id,
        selectedOptionIds: [],
        otherText: trimmed,
      };
    }
    return {
      questionId: item.id,
      selectedOptionIds: [...draft.selectedOptionIds],
      ...(hasOther && item.multiSelect ? { otherText: trimmed } : {}),
    };
  });
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

export type QuestionShortcutContext = {
  readonly currentItem: QuestionItem | undefined;
  readonly isPending: boolean;
  readonly isLastStep: boolean;
  readonly isCurrentAnswered: boolean;
  readonly canSubmit: boolean;
  readonly onSkip: () => void;
  readonly onAdvance: () => void;
  readonly onSubmit: () => void;
  readonly onPickOption: (item: QuestionItem, optionId: string) => void;
};

function isButtonOrLink(target: EventTarget | null): boolean {
  return (
    typeof HTMLElement !== "undefined" &&
    target instanceof HTMLElement &&
    (target.tagName === "BUTTON" || target.tagName === "A")
  );
}

function shouldIgnoreQuestionShortcut(
  event: globalThis.KeyboardEvent,
  isPending: boolean,
): boolean {
  return (
    isPending ||
    event.defaultPrevented ||
    event.isComposing ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    isEditableTarget(event.target)
  );
}

function handleQuestionEnterShortcut(
  event: globalThis.KeyboardEvent,
  ctx: QuestionShortcutContext,
): void {
  if (isButtonOrLink(event.target)) return;
  if (!ctx.isLastStep && ctx.isCurrentAnswered) {
    event.preventDefault();
    ctx.onAdvance();
  } else if (ctx.isLastStep && ctx.canSubmit) {
    event.preventDefault();
    ctx.onSubmit();
  }
}

export function dispatchQuestionShortcut(
  event: globalThis.KeyboardEvent,
  ctx: QuestionShortcutContext,
): void {
  if (shouldIgnoreQuestionShortcut(event, ctx.isPending)) return;
  if (event.key === "Escape") {
    event.preventDefault();
    ctx.onSkip();
    return;
  }
  if (event.key === "Enter") {
    handleQuestionEnterShortcut(event, ctx);
    return;
  }
  if (event.key < "1" || event.key > "9" || ctx.currentItem === undefined) {
    return;
  }
  const option = ctx.currentItem.options[Number(event.key) - 1];
  if (option === undefined) return;
  event.preventDefault();
  ctx.onPickOption(ctx.currentItem, option.id);
}

export function countDonePlanSteps(steps: readonly PlanStep[]): number {
  return steps.filter((step) => step.status === "done").length;
}

export function havePlanStepsChanged(
  original: readonly PlanStep[],
  edited: readonly PlanEditedStep[],
): boolean {
  if (original.length !== edited.length) return true;
  return original.some((step, idx) => {
    const next = edited[idx];
    return (
      next === undefined ||
      next.id !== step.id ||
      next.title.trim() !== step.title.trim()
    );
  });
}

export function buildPlanRespondPayload(input: {
  readonly sessionId: string;
  readonly plan: SessionPlan;
  readonly action: "approve" | "reject";
  readonly draftSteps: readonly PlanEditedStep[];
  readonly comment: string;
}): RespondPlanInput {
  const normalized = input.draftSteps.map((step) => ({
    id: step.id,
    title: step.title.trim(),
  }));
  const allValid =
    normalized.length > 0 && normalized.every((step) => step.title !== "");
  const changed = havePlanStepsChanged(input.plan.steps, normalized);
  const trimmedComment = input.comment.trim();
  return {
    sessionId: input.sessionId,
    planId: input.plan.id,
    action: input.action,
    ...(changed && allValid ? { editedSteps: normalized } : {}),
    ...(trimmedComment === "" ? {} : { comment: trimmedComment }),
  };
}

export function stepStatusLabel(status: PlanStepStatus): string {
  switch (status) {
    case "in_progress": {
      return "In progress";
    }
    case "done": {
      return "Done";
    }
    case "skipped": {
      return "Skipped";
    }
    case "failed": {
      return "Failed";
    }
    case "pending": {
      return "Pending";
    }
  }
}

export function handleInteractiveSseEvent(
  evt: StreamEvent,
  sessionId: string,
): boolean {
  if (evt.type === "question_requested") {
    const summary = evt.question.title ?? "Iris needs your input";
    announceStatus(`Question from Iris: ${summary}`, "assertive");
    maybeNotifyBackgroundEvent({
      title: "Iris has a question",
      body: summary,
      tag: `iris-question-${sessionId}`,
    });
    return true;
  }
  if (evt.type === "plan_updated" && evt.plan.status === "awaiting_approval") {
    announceStatus(`Plan ready for review: ${evt.plan.title}`, "assertive");
    maybeNotifyBackgroundEvent({
      title: "Iris proposed a plan",
      body: evt.plan.title,
      tag: `iris-plan-${sessionId}`,
    });
    return true;
  }
  return false;
}

export function buildFallbackSessionMeta(
  sessionId: string,
  snap: SessionStreamSnapshot,
): SessionMeta {
  const firstAt = snap.stream.messages[0]?.createdAt ?? "";
  return {
    id: sessionId,
    kind: sessionId === "home" ? "home" : "topic",
    title: sessionId === "home" ? "Home" : "Topic Chat",
    slug: sessionId,
    modelId: "",
    modelTier: "deep",
    reasoningEffort: "auto",
    researchMode: "off",
    webSearchEnabled: true,
    pinned: false,
    archivedAt: null,
    ephemeral: false,
    executionTargetId: "jobs-local",
    activeStreamId: snap.stream.activeStreamId,
    pendingApprovalCount: snap.pendingApprovalCount,
    lastSeq: snap.stream.highestSeq,
    unreadCount: 0,
    lastReadSeq: snap.stream.highestSeq,
    tagIds: [],
    createdAt: firstAt,
    updatedAt: snap.stream.messages.at(-1)?.createdAt ?? firstAt,
  };
}
