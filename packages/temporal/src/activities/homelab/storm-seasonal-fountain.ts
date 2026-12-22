import { z } from "zod";
import protocol from "@shepherdjerred/the-storm/server/owned/plugins/TheStorm/fountain-reconcile.json" with { type: "json" };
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
const Protocol = z
  .strictObject({
    version: z.literal(1),
    prefix: z.literal("SEASONAL_FOUNTAIN"),
    states: z
      .array(State)
      .length(State.options.length)
      .refine((states) => new Set(states).size === State.options.length),
  })
  .parse(protocol);

export type FountainReconcileResult = z.infer<typeof State> | "SLEEPING";

export async function reconcileStormFountainWithCommand(
  command: Command,
): Promise<FountainReconcileResult> {
  if (!(await stormServerReady(command))) return "SLEEPING";
  const response = await stormRcon(command, "seasonal reconcile-fountain");
  const [prefix, state, ...unexpected] = response.trim().split(/\s+/);
  if (prefix !== Protocol.prefix || unexpected.length > 0) {
    throw new Error(
      `The Storm returned a mismatched fountain reconciliation response: ${formatStormRconExcerpt(response)}`,
    );
  }
  return State.parse(state);
}

export const stormFountainActivities = {
  reconcileStormFountain: () => reconcileStormFountainWithCommand(kubectl),
};
export type StormFountainActivities = typeof stormFountainActivities;
