import { Counter, Gauge } from "prom-client";
import { register } from "./metrics.ts";

export const stormRedditOutreachSweepsTotal = new Counter({
  name: "storm_reddit_outreach_sweeps_total",
  help: "Completed The Storm Reddit outreach sweeps by stop reason",
  labelNames: ["stop_reason"] as const,
  registers: [register],
});

export const stormRedditOutreachAccountHold = new Gauge({
  name: "storm_reddit_outreach_account_hold",
  help: "Whether the shared Reddit promotion account currently has an active hold (1 = active, 0 = clear)",
  labelNames: ["hold"] as const,
  registers: [register],
});

const ACCOUNT_HOLD_KINDS = ["challenge", "logged-out"] as const;

export function setRedditAccountHoldMetric(
  activeHold: "challenge" | "logged-out" | null,
): void {
  for (const hold of ACCOUNT_HOLD_KINDS) {
    stormRedditOutreachAccountHold.set({ hold }, activeHold === hold ? 1 : 0);
  }
}
