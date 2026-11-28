import { promotionConfig } from "#config/promotion.ts";
import {
  promotionDispatchAt,
  promotionFailurePause,
  promotionModerationHold,
  promotionRunBlocked,
  type PromotionRunInput,
  type PromotionState,
  type PromotionTarget,
} from "#shared/promotion/model.ts";
import { promotionWindow } from "#shared/promotion/cadence.ts";

function scheduledWindowAllowed(
  input: PromotionRunInput,
  target: PromotionTarget,
  state: PromotionState,
) {
  return (
    input.mode === "reconcile" ||
    input.scheduled !== true ||
    promotionWindow(target, state, Date.now()).allowed
  );
}

function publishingDisabled(
  input: PromotionRunInput,
  target: PromotionTarget,
  config: Awaited<ReturnType<typeof promotionConfig>>,
) {
  return (
    input.mode === "run" &&
    (!config.enabled || !config.enabledTargets.includes(target.id))
  );
}

export async function promotionExecutionPreflight(
  input: PromotionRunInput,
  target: PromotionTarget,
  before: PromotionState,
) {
  const config = await promotionConfig();
  if (!scheduledWindowAllowed(input, target, before))
    return {
      result: {
        targetId: target.id,
        status: "deferred",
        summary: "Outside preferred window or daily action limit reached",
      },
    };
  if (publishingDisabled(input, target, config))
    return {
      result: {
        targetId: target.id,
        status: "deferred",
        summary: "Target publishing is disabled",
      },
    };
  if (
    target.action === "pending" &&
    (input.mode !== "preview" || target.hosts.includes("discord.com"))
  )
    return {
      result: { targetId: target.id, status: "blocked", summary: target.notes },
    };
  if (
    input.mode !== "reconcile" &&
    (before.lock !== null ||
      (input.mode === "run" && promotionRunBlocked(before)))
  )
    return {
      result: {
        targetId: target.id,
        status: "blocked",
        summary:
          promotionModerationHold(before) ??
          promotionFailurePause(before) ??
          before.blockedReason ??
          "Target is paused or already owned",
      },
    };
  const dispatchAt = promotionDispatchAt(target, before);
  if (input.mode === "run" && dispatchAt > Date.now())
    return {
      result: {
        targetId: target.id,
        status: "deferred",
        summary: `Caller schedule defers this action until ${new Date(dispatchAt).toISOString()}`,
      },
    };
  return { config };
}
