import { Counter, Gauge } from "prom-client";
import { register } from "./metrics.ts";

export const stormPromotionSolverReservedUsd = new Gauge({
  name: "storm_promotion_solver_reserved_usd",
  help: "Charged plus pending Anti-Captcha reservations in The Storm promotion ledger for the observed UTC month",
  labelNames: ["provider"] as const,
  registers: [register],
});

export const stormPromotionSolverAllowanceUsd = new Gauge({
  name: "storm_promotion_solver_allowance_usd",
  help: "Current monthly Anti-Captcha allowance in The Storm promotion settings",
  labelNames: ["provider"] as const,
  registers: [register],
});

export const stormPromotionSolverLastSuccessTimestampSeconds = new Gauge({
  name: "storm_promotion_solver_last_success_timestamp_seconds",
  help: "Unix timestamp when The Storm promotion allowance and ledger were last read",
  labelNames: ["provider"] as const,
  registers: [register],
});

export const stormRedditOutreachSweepsTotal = new Counter({
  name: "storm_reddit_outreach_sweeps_total",
  help: "Completed The Storm Reddit outreach sweeps by stop reason",
  labelNames: ["stop_reason"] as const,
  registers: [register],
});

export const stormRedditOutreachPublisherLastStartupFailureTimestampSeconds =
  new Gauge({
    name: "storm_reddit_outreach_publisher_last_startup_failure_timestamp_seconds",
    help: "Unix timestamp of the latest Reddit outreach publisher startup failure before generation or publication",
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
