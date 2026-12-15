import {
  CancellationScope,
  ContinueAsNew,
  condition,
  isCancellation,
  sleep,
} from "@temporalio/workflow";
import type {
  MediaNetworkActivities,
  MediaWorkflowResult,
} from "@shepherdjerred/media/automation";

export type RetentionDecision = {
  decisionId: string;
  status: "quarantine" | "purge";
};

export type RetentionEvaluation = {
  status: string;
  decisionId: string | null;
  reason?: string | null;
  wakeAt: string | null;
};

export type RetentionFileResult = {
  status: "protected" | "quarantined" | "purged";
  reason?: string | null | undefined;
};

export function protectedRetentionResult(
  status: "waiting" | "obsolete",
  reason: string | null | undefined,
): MediaWorkflowResult {
  return { status, ...(reason == null ? {} : { reason }) };
}

export type RetentionWorkflowOptions = {
  operationId: string;
  evaluate: () => Promise<RetentionEvaluation>;
  observe: () => Promise<RetentionEvaluation>;
  executeRemoval: (decision: RetentionDecision) => Promise<RetentionFileResult>;
  onRemoved: (
    decision: RetentionDecision,
    stage: "quarantined" | "purged",
  ) => Promise<MediaWorkflowResult | null>;
  finishMediaOperation: MediaNetworkActivities["finishMediaOperation"];
  continueWorkflow: () => Promise<never>;
  cancelReason: string;
  failReason: string;
  missingDecisionMessage: string;
  authorityChangedMessage: string;
  refreshFailedReason: string;
};

export async function runMediaRetentionWorkflow(
  options: RetentionWorkflowOptions,
): Promise<MediaWorkflowResult> {
  try {
    return await retainLoop(options);
  } catch (error) {
    if (error instanceof ContinueAsNew) throw error;
    await CancellationScope.nonCancellable(() =>
      options.finishMediaOperation({
        operationId: options.operationId,
        status: "reconciling",
        reason: isCancellation(error)
          ? options.cancelReason
          : options.failReason,
      }),
    );
    throw error;
  }
}

async function retainLoop(
  options: RetentionWorkflowOptions,
): Promise<MediaWorkflowResult> {
  for (let poll = 0; poll < 100; poll++) {
    const result = await options.evaluate();
    const terminal = await retentionStep(options, result);
    if (terminal !== null) {
      await options.finishMediaOperation({
        operationId: options.operationId,
        status: terminal.status === "waiting" ? "reconciling" : "completed",
        reason: terminal.reason ?? null,
      });
      return terminal;
    }
    const delay =
      result.wakeAt === null
        ? 60_000
        : Math.max(1000, new Date(result.wakeAt).getTime() - Date.now());
    await sleep(delay);
  }
  return options.continueWorkflow();
}

async function retentionStep(
  options: RetentionWorkflowOptions,
  result: RetentionEvaluation,
): Promise<MediaWorkflowResult | null> {
  if (result.status === "protected")
    return protectedRetentionResult("waiting", result.reason);
  if (result.status === "obsolete")
    return protectedRetentionResult("obsolete", result.reason);
  if (result.status === "complete") return { status: "completed" };
  if (result.status === "quarantine" || result.status === "purge") {
    if (result.decisionId === null)
      throw new Error(options.missingDecisionMessage);
    const decision: RetentionDecision = {
      decisionId: result.decisionId,
      status: result.status,
    };
    const removed = await executeFreshRetention(options, decision);
    if (removed.status === "protected")
      return protectedRetentionResult("waiting", removed.reason);
    return options.onRemoved(decision, removed.status);
  }
  return null;
}

async function runRetentionRemoval(
  options: RetentionWorkflowOptions,
  decision: RetentionDecision,
  state: { done: boolean },
): Promise<RetentionFileResult> {
  try {
    return await options.executeRemoval(decision);
  } finally {
    state.done = true;
  }
}

async function runRetentionRefresh(
  options: RetentionWorkflowOptions,
  decision: RetentionDecision,
  isDone: () => boolean,
): Promise<void> {
  while (!isDone()) {
    await condition(isDone, "20 seconds");
    if (isDone()) return;
    const current = await options.observe();
    if (
      !isDone() &&
      (current.decisionId !== decision.decisionId ||
        current.status !== decision.status)
    )
      throw new Error(options.authorityChangedMessage);
  }
}

async function executeFreshRetention(
  options: RetentionWorkflowOptions,
  decision: RetentionDecision,
): Promise<RetentionFileResult> {
  const scope = new CancellationScope();
  const state = { done: false };
  const isDone = () => state.done;
  return await scope.run(async () => {
    const fileWork = runRetentionRemoval(options, decision, state);
    const observer = runRetentionRefresh(options, decision, isDone);
    try {
      const [result] = await Promise.all([fileWork, observer]);
      return result;
    } catch (error) {
      scope.cancel();
      await Promise.allSettled([fileWork, observer]);
      if (isCancellation(error)) throw error;
      return {
        status: "protected" as const,
        reason: options.refreshFailedReason,
      };
    }
  });
}
