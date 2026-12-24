/**
 * Rejections caused by a virtual key running into a limit. The metric also counts
 * kill-switch, ACL and disabled-key refusals, which are policy working as set.
 */
export const LLM_GATEWAY_LIMIT_REASONS = [
  "budget_daily",
  "budget_weekly",
  "budget_monthly",
  "budget_provider",
  "budget_global",
  "rpm_limit",
  "tpm_limit",
] as const;
