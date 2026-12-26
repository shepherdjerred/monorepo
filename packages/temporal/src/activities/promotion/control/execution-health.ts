import type { PromotionRunInput } from "#shared/promotion/model.ts";
import { recordPromotionExecutionOutcome } from "#shared/promotion/execution-health.ts";
import type { PromotionSignInReason } from "#shared/promotion/sign-in.ts";
import {
  updatePromotionState,
  type PromotionStore,
} from "#activities/promotion/store.ts";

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
