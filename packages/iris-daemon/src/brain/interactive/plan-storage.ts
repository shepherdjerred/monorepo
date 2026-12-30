import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  SessionPlanSchema,
  type PlanEditedStep,
  type PlanStatus,
  type PlanStep,
  type QuestionAnswerEntry,
  type QuestionItem,
  type RespondPlanInput,
  type SessionPlan,
} from "@shepherdjerred/iris-protocol/interactive";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

export const DEFAULT_INTERACTIVE_TIMEOUT_MS = 10 * 60 * 1000;

export type AskQuestionOptions = {
  readonly store: FileSqliteSessionStore;
  readonly sessionId: string;
  readonly streamId?: string | undefined;
  readonly toolCallId: string;
  readonly title?: string | undefined;
  readonly questions: readonly QuestionItem[];
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
};

export type AskQuestionResult =
  | {
      readonly status: "answered";
      readonly answers: readonly QuestionAnswerEntry[];
    }
  | { readonly status: "skipped" }
  | { readonly status: "cancelled"; readonly reason: string }
  | { readonly status: "timeout" };

export type UpdatePlanOptions = {
  readonly store: FileSqliteSessionStore;
  readonly sessionId: string;
  readonly streamId?: string | undefined;
  readonly title: string;
  readonly summary?: string | undefined;
  readonly steps: readonly PlanStep[];
  readonly awaitApproval?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
};

export type UpdatePlanResult =
  | { readonly status: "updated"; readonly plan: SessionPlan }
  | {
      readonly status: "approved";
      readonly plan: SessionPlan;
      readonly comment?: string;
    }
  | {
      readonly status: "rejected";
      readonly plan: SessionPlan;
      readonly comment?: string;
    }
  | {
      readonly status: "cancelled";
      readonly plan: SessionPlan;
      readonly reason: string;
    }
  | { readonly status: "timeout"; readonly plan: SessionPlan };

const STEP_CHECKBOX: Readonly<Record<PlanStep["status"], string>> = {
  done: "[x]",
  in_progress: "[~]",
  pending: "[ ]",
  skipped: "[-]",
  failed: "[!]",
};

const REUSABLE_PLAN_STATUSES = new Set<PlanStatus>([
  "active",
  "awaiting_approval",
  "approved",
]);

export function createManagedWaiter<T>(opts: {
  readonly signal: AbortSignal | undefined;
  readonly timeoutMs: number | undefined;
  readonly onAbort: () => void;
  readonly onTimeout: () => void;
}): {
  readonly promise: Promise<T>;
  readonly cleanup: () => void;
  readonly resolve: (result: T) => void;
} {
  let resolveFn: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  const timer = setTimeout(
    opts.onTimeout,
    opts.timeoutMs ?? DEFAULT_INTERACTIVE_TIMEOUT_MS,
  );
  const cleanup = () => {
    clearTimeout(timer);
    opts.signal?.removeEventListener("abort", opts.onAbort);
  };
  let settled = false;
  opts.signal?.addEventListener("abort", opts.onAbort, { once: true });
  return {
    promise,
    cleanup,
    resolve: (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolveFn?.(result);
    },
  };
}

export function extractAbortReason(signal: AbortSignal | undefined): string {
  const reason: unknown = signal?.reason;
  if (typeof reason === "string" && reason.trim() !== "") return reason;
  if (reason instanceof Error && reason.message.trim() !== "") {
    return reason.message;
  }
  return "aborted";
}

export function isReusablePlanStatus(status: PlanStatus): boolean {
  return REUSABLE_PLAN_STATUSES.has(status);
}

export function derivePlanStatus(
  steps: readonly PlanStep[],
  awaitApproval: boolean,
): PlanStatus {
  if (awaitApproval) return "awaiting_approval";
  const allFinished = steps.every(
    (step) => step.status === "done" || step.status === "skipped",
  );
  return allFinished ? "completed" : "active";
}

export function applyEditedPlanSteps(
  existingSteps: readonly PlanStep[],
  editedSteps: readonly PlanEditedStep[] | undefined,
): PlanStep[] {
  if (editedSteps === undefined || editedSteps.length === 0) {
    return [...existingSteps];
  }
  const byId = new Map(existingSteps.map((step) => [step.id, step]));
  return editedSteps.map((edited) => {
    const prev = byId.get(edited.id);
    if (prev !== undefined) return { ...prev, title: edited.title };
    return { id: edited.id, title: edited.title, status: "pending" };
  });
}

export function renderPlanMarkdown(plan: SessionPlan): string {
  const lines: string[] = [`# ${plan.title}`];
  const summary = plan.summary?.trim();
  if (summary !== undefined && summary !== "") lines.push("", summary);
  lines.push("", `_Status: ${plan.status} · Updated: ${plan.updatedAt}_`, "");
  for (const step of plan.steps) {
    const note = step.note?.trim();
    const suffix = note !== undefined && note !== "" ? ` — ${note}` : "";
    lines.push(`- ${STEP_CHECKBOX[step.status]} ${step.title}${suffix}`);
  }
  return `${lines.join("\n")}\n`;
}

export async function writePersistedPlan(
  scratchDir: string,
  plan: SessionPlan,
): Promise<void> {
  await mkdir(scratchDir, { recursive: true });
  await Promise.all([
    writeFile(
      path.join(scratchDir, "plan.json"),
      `${JSON.stringify(plan, null, 2)}\n`,
      "utf8",
    ),
    writeFile(
      path.join(scratchDir, "plan.md"),
      renderPlanMarkdown(plan),
      "utf8",
    ),
  ]);
}

export async function readPersistedSessionPlan(
  sessionDir: string,
): Promise<SessionPlan | null> {
  const planPath = path.join(sessionDir, "scratch", "plan.json");
  let raw: string;
  try {
    raw = await readFile(planPath, "utf8");
  } catch {
    return null;
  }
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    return null;
  }
  const validated = SessionPlanSchema.safeParse(parsedJson);
  return validated.success ? validated.data : null;
}

export async function appendQuestionAnsweredCleanup(
  store: FileSqliteSessionStore,
  sessionId: string,
  questionId: string,
  streamId: string | undefined,
): Promise<void> {
  if (store.getSession(sessionId) === null) return;
  try {
    await store.appendEvent({
      seq: store.nextSeq(sessionId),
      eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
      sessionId,
      ...(streamId === undefined ? {} : { streamId }),
      timestamp: new Date().toISOString(),
      type: "question_answered",
      questionId,
      skipped: true,
      answers: [],
    });
  } catch {
    // Session may have been deleted concurrently.
  }
}

export async function persistAndEmitPlanResponse(opts: {
  readonly store: FileSqliteSessionStore;
  readonly sessionId: string;
  readonly streamId: string | undefined;
  readonly plan: SessionPlan;
  readonly input: RespondPlanInput;
}): Promise<SessionPlan> {
  const updatedPlan = SessionPlanSchema.parse({
    ...opts.plan,
    status: opts.input.action === "approve" ? "approved" : "cancelled",
    steps: applyEditedPlanSteps(opts.plan.steps, opts.input.editedSteps),
    updatedAt: new Date().toISOString(),
  });
  await writePersistedPlan(
    opts.store.getSessionScratchDir(opts.sessionId),
    updatedPlan,
  );
  const streamOpt =
    opts.streamId === undefined ? {} : { streamId: opts.streamId };
  await opts.store.appendEvent({
    seq: opts.store.nextSeq(opts.sessionId),
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: opts.sessionId,
    ...streamOpt,
    timestamp: updatedPlan.updatedAt,
    type: "plan_responded",
    planId: updatedPlan.id,
    action: opts.input.action,
    ...(opts.input.comment === undefined
      ? {}
      : { comment: opts.input.comment }),
  });
  await opts.store.appendEvent({
    seq: opts.store.nextSeq(opts.sessionId),
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId: opts.sessionId,
    ...streamOpt,
    timestamp: updatedPlan.updatedAt,
    type: "plan_updated",
    plan: updatedPlan,
  });
  return updatedPlan;
}

export async function persistCancelledPlanSafe(
  store: FileSqliteSessionStore,
  sessionId: string,
  streamId: string | undefined,
  plan: SessionPlan,
): Promise<SessionPlan> {
  const cancelled = SessionPlanSchema.parse({
    ...plan,
    status: "cancelled",
    updatedAt: new Date().toISOString(),
  });
  if (store.getSession(sessionId) === null) return cancelled;
  try {
    await writePersistedPlan(store.getSessionScratchDir(sessionId), cancelled);
    await store.appendEvent({
      seq: store.nextSeq(sessionId),
      eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
      sessionId,
      ...(streamId === undefined ? {} : { streamId }),
      timestamp: cancelled.updatedAt,
      type: "plan_updated",
      plan: cancelled,
    });
  } catch {
    // Session may have been deleted concurrently.
  }
  return cancelled;
}
