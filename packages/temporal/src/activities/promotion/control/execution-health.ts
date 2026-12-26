import type { PromotionRunInput } from "#shared/promotion/model.ts";
import { recordPromotionExecutionOutcome } from "#shared/promotion/execution-health.ts";
import type { PromotionTaskResult } from "#activities/promotion/publication/task-contract.ts";
import type { PromotionSignInReason } from "#shared/promotion/sign-in.ts";
import {
  updatePromotionState,
  type PromotionStore,
} from "#activities/promotion/store.ts";

export function promotionExecutionOutcome(result: PromotionTaskResult) {
  if (result.status === "verified") return "success";
  // The post was made; its removal is not a fault in this run.
  if (result.receipt?.status === "filtered") return "skip";
  return result.status === "deferred" ? "skip" : "failure";
}

/** Count actual executor outcomes, never previews, cooldown skips or read failures. */
export async function recordPromotionExecutionHealth(input: {
  store: PromotionStore;
  targetId: string;
  occurrenceId: string;
  mode: PromotionRunInput["mode"];
  outcome: "success" | "failure" | "skip";
  at?: string;
  signInReason?: PromotionSignInReason;
}) {
  if (input.outcome === "skip" || input.mode === "preview") return;
  if (input.mode === "reconcile" && input.outcome !== "success") return;
  const at = input.at ?? new Date().toISOString();
  await updatePromotionState(input.store, input.targetId, (state) => {
    // Ignore terminal delivery from an old owner once another occurrence took over.
    if (
      state.lastOccurrenceId !== null &&
      state.lastOccurrenceId !== input.occurrenceId
    )
      return state;
    return {
      ...state,
      lastAlertFingerprint:
        input.outcome === "success" ? null : state.lastAlertFingerprint,
      executionHealth: recordPromotionExecutionOutcome(state.executionHealth, {
        occurrenceId: input.occurrenceId,
        outcome: input.outcome,
        at,
        ...(input.signInReason === undefined
          ? {}
          : { signInReason: input.signInReason }),
      }),
    };
  });
}
