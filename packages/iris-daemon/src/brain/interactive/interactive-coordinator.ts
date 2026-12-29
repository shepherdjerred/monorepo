import {
  PendingQuestionSchema,
  SessionPlanSchema,
  type AnswerQuestionInput,
  type PendingQuestion,
  type RespondPlanInput,
  type SessionPlan,
} from "@shepherdjerred/iris-protocol/interactive";
import {
  appendQuestionAnsweredCleanup,
  createManagedWaiter,
  derivePlanStatus,
  extractAbortReason,
  isReusablePlanStatus,
  persistAndEmitPlanResponse,
  persistCancelledPlanSafe,
  readPersistedSessionPlan,
  writePersistedPlan,
  type AskQuestionOptions,
  type AskQuestionResult,
  type UpdatePlanOptions,
  type UpdatePlanResult,
} from "#src/brain/interactive/plan-storage.ts";
import type { FileSqliteSessionStore } from "#src/store/session-store.ts";

type PendingQuestionWaiter = {
  readonly question: PendingQuestion;
  readonly streamId: string | undefined;
  readonly cleanup: () => void;
  readonly resolve: (result: AskQuestionResult) => void;
};

type PendingPlanWaiter = {
  readonly plan: SessionPlan;
  readonly streamId: string | undefined;
  readonly cleanup: () => void;
  readonly resolve: (result: UpdatePlanResult) => void;
};

function buildEventEnvelope(
  store: FileSqliteSessionStore,
  sessionId: string,
  streamId: string | undefined,
  timestamp = new Date().toISOString(),
) {
  return {
    seq: store.nextSeq(sessionId),
    eventId: `evt-${crypto.randomUUID().slice(0, 8)}`,
    sessionId,
    ...(streamId === undefined ? {} : { streamId }),
    timestamp,
  };
}

export class InteractiveCoordinator {
  private readonly questions = new Map<string, PendingQuestionWaiter>();
  private readonly planApprovals = new Map<string, PendingPlanWaiter>();

  getPendingQuestion(sessionId: string): PendingQuestion | null {
    return this.questions.get(sessionId)?.question ?? null;
  }

  readPersistedPlan(sessionDir: string): Promise<SessionPlan | null> {
    return readPersistedSessionPlan(sessionDir);
  }

  async askQuestion(opts: AskQuestionOptions): Promise<AskQuestionResult> {
    if (opts.signal?.aborted === true) {
      return { status: "cancelled", reason: extractAbortReason(opts.signal) };
    }
    if (this.questions.has(opts.sessionId)) {
      await this.settleQuestionAborted(opts.store, opts.sessionId, undefined, {
        status: "cancelled",
        reason: "superseded",
      });
    }

    const question = PendingQuestionSchema.parse({
      id: `q-${crypto.randomUUID().slice(0, 8)}`,
      sessionId: opts.sessionId,
      toolCallId: opts.toolCallId,
      ...(opts.title === undefined ? {} : { title: opts.title }),
      questions: opts.questions,
      createdAt: new Date().toISOString(),
    });

    const managed = createManagedWaiter<AskQuestionResult>({
      signal: opts.signal,
      timeoutMs: opts.timeoutMs,
      onAbort: () => {
        void this.settleQuestionAborted(
          opts.store,
          opts.sessionId,
          question.id,
          { status: "cancelled", reason: extractAbortReason(opts.signal) },
        );
      },
      onTimeout: () => {
        void this.settleQuestionAborted(
          opts.store,
          opts.sessionId,
          question.id,
          { status: "timeout" },
        );
      },
    });
    const waiter: PendingQuestionWaiter = {
      question,
      streamId: opts.streamId,
      cleanup: managed.cleanup,
      resolve: managed.resolve,
    };
    this.questions.set(opts.sessionId, waiter);

    try {
      await opts.store.appendEvent({
        ...buildEventEnvelope(
          opts.store,
          opts.sessionId,
          opts.streamId,
          question.createdAt,
        ),
        type: "question_requested",
        question,
      });
    } catch (error) {
      if (this.questions.get(opts.sessionId) === waiter) {
        this.questions.delete(opts.sessionId);
      }
      managed.cleanup();
      throw error;
    }

    return managed.promise;
  }

  async answerQuestion(
    store: FileSqliteSessionStore,
    input: AnswerQuestionInput,
  ): Promise<{ readonly ok: boolean }> {
    const waiter = this.questions.get(input.sessionId);
    if (waiter === undefined || waiter.question.id !== input.questionId) {
      return { ok: false };
    }
    this.questions.delete(input.sessionId);
    waiter.cleanup();

    const answers = input.skipped ? [] : input.answers;
    await store.appendEvent({
      ...buildEventEnvelope(store, input.sessionId, waiter.streamId),
      type: "question_answered",
      questionId: input.questionId,
      skipped: input.skipped,
      answers,
    });
    waiter.resolve(
      input.skipped ? { status: "skipped" } : { status: "answered", answers },
    );
    return { ok: true };
  }

  async updatePlan(opts: UpdatePlanOptions): Promise<UpdatePlanResult> {
    const oldWaiter = this.planApprovals.get(opts.sessionId);
    if (oldWaiter !== undefined) {
      this.planApprovals.delete(opts.sessionId);
      oldWaiter.resolve({
        status: "cancelled",
        plan: oldWaiter.plan,
        reason: "superseded",
      });
    }

    const existing = await this.readPersistedPlan(
      opts.store.getSessionDir(opts.sessionId),
    );
    const planId =
      existing !== null && isReusablePlanStatus(existing.status)
        ? existing.id
        : `plan-${crypto.randomUUID().slice(0, 8)}`;
    const awaitApproval = opts.awaitApproval === true;
    const plan = SessionPlanSchema.parse({
      id: planId,
      title: opts.title,
      ...(opts.summary === undefined ? {} : { summary: opts.summary }),
      status: derivePlanStatus(opts.steps, awaitApproval),
      steps: opts.steps,
      updatedAt: new Date().toISOString(),
    });

    await writePersistedPlan(
      opts.store.getSessionScratchDir(opts.sessionId),
      plan,
    );
    if (!awaitApproval) {
      await this.appendPlanUpdatedEvent(opts, plan);
      return { status: "updated", plan };
    }
    if (opts.signal?.aborted === true) {
      await this.appendPlanUpdatedEvent(opts, plan);
      const cancelled = await persistCancelledPlanSafe(
        opts.store,
        opts.sessionId,
        opts.streamId,
        plan,
      );
      return {
        status: "cancelled",
        plan: cancelled,
        reason: extractAbortReason(opts.signal),
      };
    }

    const { waiter, promise } = this.registerPlanWaiter(opts, plan);
    try {
      await this.appendPlanUpdatedEvent(opts, plan);
    } catch (error) {
      if (this.planApprovals.get(opts.sessionId) === waiter) {
        this.planApprovals.delete(opts.sessionId);
      }
      waiter.cleanup();
      throw error;
    }
    return promise;
  }

  async respondPlan(
    store: FileSqliteSessionStore,
    input: RespondPlanInput,
  ): Promise<{ readonly ok: boolean }> {
    const waiter = this.planApprovals.get(input.sessionId);
    if (waiter !== undefined) {
      if (waiter.plan.id !== input.planId) return { ok: false };
      this.planApprovals.delete(input.sessionId);
      waiter.cleanup();
      const updatedPlan = await persistAndEmitPlanResponse({
        store,
        sessionId: input.sessionId,
        streamId: waiter.streamId,
        plan: waiter.plan,
        input,
      });
      waiter.resolve({
        status: input.action === "approve" ? "approved" : "rejected",
        plan: updatedPlan,
        ...(input.comment === undefined ? {} : { comment: input.comment }),
      });
      return { ok: true };
    }

    if (store.getSession(input.sessionId) === null) return { ok: false };
    const persisted = await this.readPersistedPlan(
      store.getSessionDir(input.sessionId),
    );
    if (persisted === null || persisted.id !== input.planId) {
      return { ok: false };
    }
    await persistAndEmitPlanResponse({
      store,
      sessionId: input.sessionId,
      streamId: undefined,
      plan: persisted,
      input,
    });
    return { ok: true };
  }

  async cancelSession(
    store: FileSqliteSessionStore,
    sessionId: string,
    reason: string,
  ): Promise<void> {
    await Promise.all([
      this.settleQuestionAborted(store, sessionId, undefined, {
        status: "cancelled",
        reason,
      }),
      this.settlePlanAborted(store, sessionId, undefined, reason),
    ]);
  }

  private appendPlanUpdatedEvent(opts: UpdatePlanOptions, plan: SessionPlan) {
    return opts.store.appendEvent({
      ...buildEventEnvelope(
        opts.store,
        opts.sessionId,
        opts.streamId,
        plan.updatedAt,
      ),
      type: "plan_updated",
      plan,
    });
  }

  private registerPlanWaiter(opts: UpdatePlanOptions, plan: SessionPlan) {
    const managed = createManagedWaiter<UpdatePlanResult>({
      signal: opts.signal,
      timeoutMs: opts.timeoutMs,
      onAbort: () => {
        void this.settlePlanAborted(
          opts.store,
          opts.sessionId,
          plan.id,
          extractAbortReason(opts.signal),
        );
      },
      onTimeout: () => {
        void this.settlePlanAborted(
          opts.store,
          opts.sessionId,
          plan.id,
          "timeout",
        );
      },
    });
    const waiter: PendingPlanWaiter = {
      plan,
      streamId: opts.streamId,
      cleanup: managed.cleanup,
      resolve: managed.resolve,
    };
    this.planApprovals.set(opts.sessionId, waiter);
    return { waiter, promise: managed.promise };
  }

  private async settleQuestionAborted(
    store: FileSqliteSessionStore,
    sessionId: string,
    expectedQuestionId: string | undefined,
    result: Extract<AskQuestionResult, { status: "cancelled" | "timeout" }>,
  ): Promise<void> {
    const waiter = this.questions.get(sessionId);
    if (waiter === undefined) return;
    if (
      expectedQuestionId !== undefined &&
      waiter.question.id !== expectedQuestionId
    ) {
      return;
    }
    this.questions.delete(sessionId);
    waiter.cleanup();
    await appendQuestionAnsweredCleanup(
      store,
      sessionId,
      waiter.question.id,
      waiter.streamId,
    );
    waiter.resolve(result);
  }

  private async settlePlanAborted(
    store: FileSqliteSessionStore,
    sessionId: string,
    expectedPlanId: string | undefined,
    reason: string,
  ): Promise<void> {
    const waiter = this.planApprovals.get(sessionId);
    if (waiter === undefined) return;
    if (expectedPlanId !== undefined && waiter.plan.id !== expectedPlanId) {
      return;
    }
    this.planApprovals.delete(sessionId);
    waiter.cleanup();
    const cancelled = await persistCancelledPlanSafe(
      store,
      sessionId,
      waiter.streamId,
      waiter.plan,
    );
    waiter.resolve(
      reason === "timeout"
        ? { status: "timeout", plan: cancelled }
        : { status: "cancelled", plan: cancelled, reason },
    );
  }
}
