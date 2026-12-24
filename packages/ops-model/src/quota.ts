import { OPS_POLICY } from "./policy.ts";
import type { Severity } from "./severity.ts";

/**
 * Severity of one subscription quota window.
 *
 * Subscription quota usage is strictly informational: Hub's `/llm` and `/llm/spend`
 * surfaces render live quota meters and reset countdowns, but subscription
 * usage never escalates to `warning` or `error` (so it cannot trigger Hub
 * Home's status banner, Needs attention, `toolkit ops summary` Top attention,
 * or Ops Digest alerts).
 */
export function quotaWindowSeverity({
  usedRatio,
}: {
  usedRatio: number;
  resetsAtMs?: number;
  nowMs: number;
}): Extract<Severity, "ok" | "info"> {
  return usedRatio >= OPS_POLICY.quotaWarningRatio ? "info" : "ok";
}
