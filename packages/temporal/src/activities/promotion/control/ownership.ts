import { expireUncertainAttempts } from "#shared/promotion/attempt-expiry.ts";
import { WorkflowNotFoundError } from "@temporalio/client";
import type {
  PromotionState,
  PromotionTarget,
} from "#shared/promotion/model.ts";
import {
  updatePromotionState,
  type PromotionStore,
} from "#activities/promotion/store.ts";

/** Retention only deletes closed Workflows; the margin exceeds any Activity's life. */
const DELETED_HISTORY_MS = 86_400_000;

/** A closed Workflow is evidence; an elapsed lease or quiet agent is not. */
export async function reconcileClosedPromotionOwner(input: {
  store: PromotionStore;
  target: PromotionTarget;
  state: PromotionState;
  ownerRunning: (workflowId: string, runId: string) => Promise<boolean>;
}): Promise<PromotionState> {
  const owner = input.state.lock;
  if (owner === null) return await expireUnowned(input);
  const workflowId = `storm-promotion/${input.state.targetId}`;
  const prefix = `${workflowId}/`;
  if (!owner.occurrenceId.startsWith(prefix))
    throw new Error("Promotion lock has an invalid Workflow identity");
  const runId = owner.occurrenceId.slice(prefix.length);
  try {
    if (await input.ownerRunning(workflowId, runId)) return input.state;
  } catch (error: unknown) {
    const missing = error instanceof WorkflowNotFoundError;
    if (
      !missing ||
      Date.now() < Date.parse(owner.acquiredAt) + DELETED_HISTORY_MS
    ) {
      const blockedReason = missing
        ? "Owning Workflow history is unavailable; retain the claim and reconcile remote history"
        : "Could not verify the owning Workflow status; retain the claim and recheck ownership";
      return await updatePromotionState(
        input.store,
        input.state.targetId,
        (state) =>
          state.lock?.occurrenceId === owner.occurrenceId
            ? {
                ...state,
                blockedReason,
              }
            : state,
      );
    }
  }
  return await updatePromotionState(
    input.store,
    input.state.targetId,
    (current) => {
      if (current.lock?.occurrenceId !== owner.occurrenceId) return current;
      const state = expireUncertainAttempts(input.target, current, Date.now());
      const uncertain = state.attempts.some(
        (attempt) => attempt.status === "uncertain",
      );
      return {
        ...state,
        lock: uncertain ? state.lock : null,
        blockedReason: uncertain
          ? "Owning Workflow closed with an uncertain submission; reconcile remote history"
          : state.blockedReason,
      };
    },
  );
}

async function expireUnowned(input: {
  store: PromotionStore;
  target: PromotionTarget;
  state: PromotionState;
}): Promise<PromotionState> {
  const { store, target, state } = input;
  if (expireUncertainAttempts(target, state, Date.now()) === state)
    return state;
  return await updatePromotionState(store, target.id, (current) =>
    current.lock === null
      ? expireUncertainAttempts(target, current, Date.now())
      : current,
  );
}
