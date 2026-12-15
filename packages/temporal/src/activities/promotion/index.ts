import { randomInt } from "node:crypto";
import { Context } from "@temporalio/activity";
import { deferredProviderBudgetReason } from "#lib/agent-runner/errors.ts";
import {
  states,
  solverSpend,
  inspectPromotionTick,
} from "./control/dispatch.ts";
import { parseTemporalNamespace } from "#shared/infra/temporal-namespace.ts";
import type { z } from "zod/v4";
import {
  PromotionControlSchema,
  resumePausedRedditPromotionAt,
} from "#shared/promotion/control.ts";
import {
  PromotionRunInputSchema,
  promotionDispatchAt,
  resumePromotionState,
  promotionRunBlocked,
  nextPromotionEligibleAt,
  promotionStateSummary,
  type PromotionState,
  type PromotionTarget,
  type PromotionRunInput,
} from "#shared/promotion/model.ts";
import { redactSecrets } from "#shared/redact.ts";
import { agentTaskSecretTokens } from "#activities/agent/agent-task-env.ts";
import { runBudgetedPromotion } from "./control/budgeted-agent.ts";
import {
  RedditAccountBusy,
  readRedditPromotionAccount,
  recoverClosedRedditOwner,
  withRedditPromotionAccount,
} from "./reddit-outreach/ownership.ts";
import { restoreRedditPromotionAccountActivity } from "./reddit-outreach/restore-account.ts";
import { sweepRedditOutreach } from "./reddit-sweep.ts";
import { readRedditSweepDay } from "./reddit-outreach/sweep-audit.ts";
import { reconcileRedditOutreachReply } from "./reddit-outreach/reconcile.ts";
import type { PromotionTaskResult } from "./publication/task-contract.ts";
import { promotionManifest, promotionTarget } from "./manifest.ts";
import {
  includeRedditOutreachReport,
  promotionAlertFingerprint,
  promotionReport,
} from "./report.ts";
import { recordPromotionExecutionHealth } from "./control/execution-health.ts";
import { PromotionBudgetStop, promotionSpendDay } from "./control/budget.ts";
import { promotionExecutionPreflight } from "./control/execution-preflight.ts";
import { trackPromotionExecution } from "./control/tracked-execution.ts";
import { resetReconciliation } from "./control/reconciliation.ts";
import { finishPromotionBatch } from "./control/batches.ts";
import { resolvePromotionAbsenceActivity } from "./control/absence-resolution-activity.ts";
import { allocatePromotionAi } from "./control/ai-allocation.ts";
import { readPromotionSpend } from "./control/status.ts";
import { preparePromotionNews } from "./publication/news-assignment.ts";
import { assertPreviousRedditPostVisible } from "./publication/recheck-reddit.ts";
import { includeStormNewsReport } from "./news/report.ts";
import {
  assertPromotionOwnership,
  promotionStore,
  readPromotionState,
  updatePromotionState,
} from "./store.ts";

function verifiedOccurrence(
  current: PromotionState,
  started: PromotionState,
  occurrenceId: string,
  reconcile: boolean,
): boolean {
  return current.attempts.some(
    (attempt) =>
      attempt.status === "verified" &&
      (attempt.occurrenceId === occurrenceId ||
        (reconcile &&
          started.attempts.some(
            (old) =>
              old.occurrenceId === attempt.occurrenceId &&
              old.status === "uncertain",
          ))),
  );
}

function scheduleAfterReceipt(
  target: PromotionTarget,
  state: PromotionState,
  verified: boolean,
): PromotionState {
  if (!verified) return state;
  const next = { ...state, bufferSeconds: randomInt(900, 1801) };
  return {
    ...next,
    nextEligibleAt:
      next.preflight === null
        ? new Date(
            Math.max(
              next.nextEligibleAt === null
                ? 0
                : Date.parse(next.nextEligibleAt),
              ...next.attempts
                .filter((item) => item.status !== "no-action")
                .map(
                  (item) =>
                    Date.parse(item.settledAt ?? item.attemptedAt) +
                    (target.minimumIntervalSeconds + next.bufferSeconds) * 1000,
                ),
            ),
          ).toISOString()
        : nextPromotionEligibleAt(target, next, Date.now()),
  };
}

function executionBlocker(
  state: PromotionState,
  result: PromotionTaskResult,
  verified: boolean,
  uncertain: boolean,
): string | null {
  if (uncertain)
    return "Submission outcome uncertain; reconcile the remote result";
  if (!verified && result.status === "verified")
    return "Agent claimed publication without a verified browser receipt";
  if (result.status === "blocked") return result.summary;
  return !verified &&
    result.status === "deferred" &&
    result.nativeCooldownObserved !== true &&
    (state.nextEligibleAt === null ||
      Date.parse(state.nextEligibleAt) <= Date.now())
    ? "Site cooldown was reported without a future deadline"
    : null;
}

function assertPublishingNamespace(mode: PromotionRunInput["mode"]): void {
  if (
    mode === "run" &&
    parseTemporalNamespace(Bun.env["TEMPORAL_NAMESPACE"]) !== "prod"
  )
    throw new Error("Promotion publishing requires the production namespace");
}

async function executePromotion(raw: PromotionRunInput) {
  return await trackPromotionExecution(raw, executePromotionTask);
}

async function executePromotionTask(raw: PromotionRunInput): Promise<{
  targetId: string;
  status: string;
  summary: string;
  receiptUrl?: string;
}> {
  const input = PromotionRunInputSchema.parse(raw);
  assertPublishingNamespace(input.mode);
  const target = promotionTarget(input.targetId);
  const store = promotionStore();
  const { info, cancellationSignal } = Context.current();
  if (info.workflowExecution === undefined)
    throw new Error("Promotion requires a Workflow-owned Activity");
  if (info.workflowExecution.workflowId !== `storm-promotion/${target.id}`)
    throw new Error("Promotion Workflow ID must be storm-promotion/<targetId>");
  const occurrenceId = `${info.workflowExecution.workflowId}/${info.workflowExecution.runId}`;
  const before = await readPromotionState(store, target.id);
  const news = await preparePromotionNews(input, target, before);
  if (news.result !== undefined) return news.result;
  const preflight = await promotionExecutionPreflight(input, target, before);
  if (preflight.result !== undefined) return preflight.result;
  const { config } = preflight;
  if (target.account === "reddit") {
    // A retry must not overwrite the prior owner's settlement evidence when
    // Temporal is unavailable or the previous writer still owns the account.
    await recoverClosedRedditOwner(store, cancellationSignal);
    const account = await readRedditPromotionAccount(store);
    if (account.owner !== null)
      return {
        targetId: target.id,
        status: "deferred",
        summary: "The Reddit promotion account is already owned",
      };
  }
  const state = await updatePromotionState(store, target.id, (current) => {
    if (
      input.mode !== "reconcile" &&
      (current.lock !== null ||
        (input.mode === "run" && promotionRunBlocked(current)))
    )
      throw new Error("Promotion target is already owned or paused");
    if (
      input.mode === "run" &&
      promotionDispatchAt(target, current) > Date.now()
    )
      throw new Error("Caller schedule changed before executor claim");
    return {
      ...current,
      lock: { occurrenceId, acquiredAt: new Date().toISOString() },
      lastOccurrenceId: occurrenceId,
    };
  });
  try {
    const execute = async () => {
      if (input.mode === "run")
        await assertPreviousRedditPostVisible({
          target,
          state,
          store,
          occurrenceId,
          signal: cancellationSignal,
        });
      return await runBudgetedPromotion(
        {
          ...(input.batchId === undefined ? {} : { batchId: input.batchId }),
          ...(input.scheduled === true ? { scheduled: true } : {}),
          ...(news.approvedNews === undefined
            ? {}
            : { approvedNews: news.approvedNews }),
          target,
          state,
          occurrenceId,
          mode: input.mode,
          store,
        },
        { model: config.model, dailySpendUsd: config.dailySpendUsd },
      );
    };
    const outcome = await runWithPromotionAccount({
      target,
      store,
      occurrenceId,
      execute,
    });
    const result = outcome.result;
    const recorded = await store.put(
      `runs/${encodeURIComponent(occurrenceId)}.json`,
      {
        result,
        usage: outcome.usage,
        browserTrace: outcome.browserTrace,
        targetId: target.id,
        completedAt: new Date().toISOString(),
      },
      undefined,
    );
    if (!recorded) throw new Error("Promotion run audit already exists");
    const settled = await updatePromotionState(store, target.id, (current) => {
      assertPromotionOwnership(current, occurrenceId);
      const uncertain = current.attempts.some(
        (attempt) => attempt.status === "uncertain",
      );
      const verified = verifiedOccurrence(
        current,
        state,
        occurrenceId,
        input.mode === "reconcile",
      );
      const blockedReason = executionBlocker(
        current,
        result,
        verified,
        uncertain,
      );
      const next = {
        ...current,
        blockedReason,
        lock: uncertain ? current.lock : null,
      };
      return scheduleAfterReceipt(target, next, verified);
    });
    return {
      targetId: target.id,
      status: settled.blockedReason === null ? result.status : "blocked",
      summary: settled.blockedReason ?? result.summary,
      ...(result.receipt?.status === "verified"
        ? { receiptUrl: result.receipt.url }
        : {}),
    };
  } catch (error: unknown) {
    if (error instanceof RedditAccountBusy) {
      await updatePromotionState(store, target.id, (current) => {
        assertPromotionOwnership(current, occurrenceId);
        return { ...current, lock: null };
      });
      return {
        targetId: target.id,
        status: "deferred",
        summary: error.message,
      };
    }
    return await failedExecution({
      store,
      target,
      occurrenceId,
      state,
      mode: input.mode,
      error,
    });
  }
}

async function failedExecution(input: {
  store: ReturnType<typeof promotionStore>;
  target: PromotionTarget;
  occurrenceId: string;
  state: PromotionState;
  mode: PromotionRunInput["mode"];
  error: unknown;
}) {
  const { store, target, occurrenceId, state, error } = input;
  const budgetStop =
    error instanceof PromotionBudgetStop
      ? error.message
      : deferredProviderBudgetReason(error);
  if (budgetStop !== undefined) {
    await updatePromotionState(store, target.id, (current) => {
      assertPromotionOwnership(current, occurrenceId);
      return { ...current, lock: null };
    });
    return {
      targetId: target.id,
      status: "deferred",
      summary: budgetStop,
    };
  }
  await recordPromotionExecutionHealth({
    store,
    targetId: target.id,
    occurrenceId,
    mode: input.mode,
    outcome: "failure",
  });
  const reason = redactSecrets(
    error instanceof Error ? error.message : String(error),
    agentTaskSecretTokens(undefined),
  );
  await updatePromotionState(store, target.id, (current) => {
    assertPromotionOwnership(current, occurrenceId);
    const uncertain = current.attempts.some(
      (attempt) => attempt.status === "uncertain",
    );
    return scheduleAfterReceipt(
      target,
      {
        ...current,
        lock: uncertain ? current.lock : null,
        blockedReason: reason,
      },
      verifiedOccurrence(
        current,
        state,
        occurrenceId,
        input.mode === "reconcile",
      ),
    );
  });
  return { targetId: target.id, status: "blocked", summary: reason };
}

async function managePromotion(raw: z.infer<typeof PromotionControlSchema>) {
  const input = PromotionControlSchema.parse(raw);
  const targets =
    input.targetId === undefined
      ? promotionManifest.targets
      : [promotionTarget(input.targetId)];
  if (input.operation === "status")
    return await Promise.all(
      targets.map(async (target) =>
        promotionStateSummary(
          await readPromotionState(promotionStore(), target.id),
        ),
      ),
    );
  const paused = input.operation === "pause";
  const { notBefore } = input;
  const changed = await Promise.all(
    targets.map((target) =>
      updatePromotionState(promotionStore(), target.id, (state) => {
        if (paused) return { ...state, paused: true };
        if (notBefore !== undefined)
          return resumePausedRedditPromotionAt(
            target,
            state,
            notBefore,
            Date.now(),
          );
        return resumePromotionState(state, input.targetId !== undefined);
      }),
    ),
  );
  if (!paused && notBefore === undefined)
    for (const state of changed)
      await resetReconciliation(promotionStore(), state);
  return changed.map((state) => promotionStateSummary(state));
}

async function acknowledgePromotionAlert(
  targetId: string,
  fingerprint: string,
) {
  promotionTarget(targetId);
  await updatePromotionState(promotionStore(), targetId, (state) =>
    promotionAlertFingerprint(state) === fingerprint
      ? { ...state, lastAlertFingerprint: fingerprint }
      : state,
  );
}

async function runWithPromotionAccount(input: {
  target: PromotionTarget;
  store: ReturnType<typeof promotionStore>;
  occurrenceId: string;
  execute: () => ReturnType<typeof runBudgetedPromotion>;
}) {
  if (input.target.account !== "reddit") return await input.execute();
  return await withRedditPromotionAccount(
    input.store,
    input.occurrenceId,
    input.execute,
  );
}

async function collectPromotionDailyReport() {
  const report = promotionReport(
    await states(),
    await solverSpend(),
    undefined,
    await readPromotionSpend(),
  );
  const day = promotionSpendDay(new Date(Date.now() - 86_400_000));
  const sweeps = await readRedditSweepDay(promotionStore(), day);
  return await includeStormNewsReport(
    includeRedditOutreachReport(report, day, sweeps),
  );
}

export const promotionControlActivities = {
  resolvePromotionAbsence: resolvePromotionAbsenceActivity,
  allocatePromotionAi,
  finishPromotionBatch: async (input: { id: string; overlaps: string[] }) =>
    finishPromotionBatch({ ...input, store: promotionStore() }),
  inspectPromotionTick,
  managePromotion,
  acknowledgePromotionAlert,
  collectPromotionDailyReport,
};
export const promotionAgentActivities = {
  executePromotion,
  sweepRedditOutreach,
  reconcileRedditOutreachReply,
  restoreRedditPromotionAccountActivity,
};
export type PromotionActivities = typeof promotionControlActivities &
  typeof promotionAgentActivities;
