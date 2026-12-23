import { z } from "zod";
import {
  formatStormRconExcerpt,
  kubectl,
  stormRcon,
  stormServerReady,
  type Command,
} from "./mining-reset-kubectl.ts";

const State = z.enum([
  "UNCHANGED",
  "PLACED",
  "RESTORED",
  "DEFERRED",
  "DRIFT",
  "PAUSED",
]);
const PREFIX = "SEASONAL_WORLD";

export type SeasonalWorldReconcileResult = z.infer<typeof State> | "SLEEPING";

export async function reconcileStormSeasonalWorldWithCommand(
  command: Command,
): Promise<SeasonalWorldReconcileResult> {
  if (!(await stormServerReady(command))) return "SLEEPING";
  const response = await stormRcon(command, "seasonal reconcile-world");
  const [prefix, state, ...unexpected] = response.trim().split(/\s+/);
  if (prefix !== PREFIX || unexpected.length > 0) {
    throw new Error(
      `The Storm returned a mismatched seasonal world reconciliation response: ${formatStormRconExcerpt(response)}`,
    );
  }
  return State.parse(state);
}

export const stormSeasonalWorldActivities = {
  reconcileStormSeasonalWorld: () =>
    reconcileStormSeasonalWorldWithCommand(kubectl),
};
export type StormSeasonalWorldActivities = typeof stormSeasonalWorldActivities;
