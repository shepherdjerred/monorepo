import { z } from "zod/v4";
import {
  reviewLatestPromotionFilter,
  type PromotionState,
  type PromotionTarget,
} from "./model.ts";

export const PromotionControlSchema = z
  .strictObject({
    operation: z.enum(["status", "pause", "resume"]),
    targetId: z.string().optional(),
    notBefore: z.iso.datetime().optional(),
  })
  .refine(
    ({ operation, targetId, notBefore }) =>
      notBefore === undefined ||
      (operation === "resume" && targetId !== undefined),
    "A resume deadline requires one exact target",
  );

export function resumePausedRedditPromotionAt(
  target: PromotionTarget,
  state: PromotionState,
  notBefore: string,
  now: number,
): PromotionState {
  if (target.account !== "reddit" || target.action !== "repost")
    throw new Error("A resume deadline requires a standalone Reddit target");
  const requested = Date.parse(notBefore);
  const existing =
    state.nextEligibleAt === null ? 0 : Date.parse(state.nextEligibleAt);
  if (!state.paused) {
    // A retried control Activity may already have committed this deadline.
    if (existing >= requested && existing > now) return state;
    throw new Error("Pause the target before setting a resume deadline");
  }
  if (state.lock !== null)
    throw new Error("The target has an owning execution that must settle");
  if (requested <= now)
    throw new Error("The resume deadline must be in the future");
  return {
    ...state,
    ...reviewLatestPromotionFilter(state),
    paused: false,
    nextEligibleAt: existing >= requested ? state.nextEligibleAt : notBefore,
  };
}
