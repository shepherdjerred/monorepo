import type { PromotionBatch } from "@shepherdjerred/ops-model/promotion/model.ts";
import type {
  PromotionState,
  PromotionTarget,
} from "#shared/promotion/model.ts";
import {
  promotionFailurePause,
  promotionModerationHold,
  promotionNeedsNews,
  promotionRunBlocked,
} from "#shared/promotion/model.ts";
import { promotionWindow } from "#shared/promotion/cadence.ts";
import { promotionFailureHistory } from "#shared/promotion/execution-health.ts";

export type PromotionPlanningObservation = {
  available: boolean;
  enabled: boolean;
  enabledTargets: string[];
  schedule:
    | { status: "active"; times: string[] }
    | { status: "paused" | "unavailable" | "exhausted" };
};

const none = (nextPlannedReason: string) => ({
  nextPlannedAt: null,
  nextPlannedReason,
});

function heldReason(target: PromotionTarget, state: PromotionState) {
  if (target.action === "pending" || target.action === "inspect")
    return "Setup required";
  if (state.attempts.some((attempt) => attempt.status === "uncertain"))
    return "Awaiting reconciliation";
  if (state.paused) return "Paused";
  return (
    promotionModerationHold(state) ??
    promotionFailurePause(state) ??
    (promotionRunBlocked(state) ? "Awaiting cooldown deadline" : null)
  );
}

function activeReason(batches: PromotionBatch[], targetId: string) {
  const active = batches.flatMap((batch) =>
    batch.finishedAt === null && batch.interrupted !== true
      ? batch.entries.filter(
          (entry) =>
            entry.targetId === targetId &&
            (entry.effectiveMode ?? batch.mode) === "run" &&
            (entry.status === "queued" || entry.status === "running"),
        )
      : [],
  );
  if (active.some((entry) => entry.status === "running")) return "In progress";
  return active.length > 0 ? "Queued" : null;
}

function plannedSweeps(
  target: PromotionTarget,
  planning: PromotionPlanningObservation | undefined,
): string[] | string {
  if (planning === undefined) return "Schedule unavailable";
  if (!planning.available) return "Configuration unavailable";
  if (!planning.enabled) return "Automation disabled";
  if (!planning.enabledTargets.includes(target.id)) return "Not enabled";
  if (promotionNeedsNews(target)) return "Only after an approved weekly update";
  if (planning.schedule.status === "paused") return "Schedule paused";
  if (planning.schedule.status === "exhausted")
    return "Schedule action limit reached";
  return planning.schedule.status === "active"
    ? planning.schedule.times
    : "Schedule unavailable";
}

/** Read-only forecast of a dispatch opportunity, never a reservation or eligibility override. */
export function promotionNextPlanned(input: {
  target: PromotionTarget;
  state: PromotionState;
  batches: PromotionBatch[];
  now: number;
  planning?: PromotionPlanningObservation;
}) {
  const { target, state, planning, now } = input;
  const held = heldReason(target, state);
  if (held !== null) return none(held);
  const active = activeReason(input.batches, target.id);
  if (active !== null) return none(active);
  if (state.lock !== null) return none("Awaiting owner settlement");
  const sweeps = plannedSweeps(target, planning);
  if (typeof sweeps === "string") return none(sweeps);
  for (const value of [...sweeps].sort((a, b) => a.localeCompare(b))) {
    const sweep = Date.parse(value);
    if (sweep < now) continue;
    const window = promotionWindow(target, state, sweep);
    if (window.canDispatch) {
      const failures = promotionFailureHistory(state.executionHealth);
      return {
        nextPlannedAt: new Date(Math.max(sweep, window.dueAt)).toISOString(),
        nextPlannedReason:
          failures === null
            ? "Expected scheduled opportunity"
            : `Expected retry. ${failures}`,
      };
    }
  }
  return none("Beyond schedule forecast");
}
