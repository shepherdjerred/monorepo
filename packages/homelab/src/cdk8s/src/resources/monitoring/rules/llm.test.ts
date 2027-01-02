import { expect, test } from "vitest";
import {
  getLlmRuleGroups,
  LLM_BILLED_PROJECT_CAP_WARNING_RATIO,
  LLM_DAILY_SPEND_CRITICAL_USD,
  LLM_DAILY_SPEND_WARNING_USD,
  LLM_GATEWAY_ERROR_RATE_WARNING_RATIO,
  LLM_GATEWAY_MIN_REQUESTS_FOR_ERROR_RATE,
  LLM_GATEWAY_UPSTREAM_QUOTA_MIN_REJECTIONS,
  LLM_LONG_CONTEXT_DAILY_WARNING_USD,
  LLM_UNATTRIBUTED_WEEKLY_GAP_USD,
  LLM_WEEKLY_SPEND_CRITICAL_USD,
  LLM_WEEKLY_SPEND_WARNING_USD,
  LLM_WORKLOAD_SPIKE_FLOOR_USD_PER_HOUR,
  LLM_WORKLOAD_SPIKE_RATIO,
} from "./llm.ts";
import { LLM_GATEWAY_BODY_CUT_REASONS } from "./llm-gateway/archive.ts";
import {
  LLM_GATEWAY_BUDGET_CRITICAL_RATIO,
  LLM_GATEWAY_BUDGET_WARNING_RATIO,
} from "./llm-gateway/budget-totals.ts";
import { LLM_GATEWAY_LIMIT_REASONS } from "./llm-gateway/limits.ts";

const GATEWAY_METRICS_RS = new URL(
  "../../../../../../../llm-gateway/src/metrics.rs",
  import.meta.url,
);

const GATEWAY_BODY_MEMORY_RS = new URL(
  "../../../../../../../llm-gateway/src/metrics/body_memory.rs",
  import.meta.url,
);

const GATEWAY_BODY_CUT_RS = new URL(
  "../../../../../../../llm-gateway/src/types/body_cut.rs",
  import.meta.url,
);

const GATEWAY_REJECTIONS_RS = new URL(
  "../../../../../../../llm-gateway/src/types/rejection.rs",
  import.meta.url,
);

const TEMPORAL_BUDGET_TOTALS_CHECK = new URL(
  "../../../../../../../temporal/src/activities/ops/llm/gateway-ledger.ts",
  import.meta.url,
);

function allRules() {
  return getLlmRuleGroups().flatMap(({ rules: groupRules }) => groupRules);
}

function alertNamed(name: string) {
  return allRules().find((rule) => rule?.alert === name);
}

test("keeps LLM recording and runtime alert coverage together", () => {
  const serialized = JSON.stringify(getLlmRuleGroups());
  expect(serialized).toContain("llm:requests:rate5m");
  expect(serialized).toContain("llm:cost_usd:rate5m");
  expect(serialized).toContain("llm:request_duration:p95_5m");
  expect(serialized).toContain("LlmStructuredOutputExhausted");

  // Retired router/Brim/external-push signals are gone: their metrics are no
  // longer emitted, so a surviving rule would sit silently at zero.
  for (const retired of [
    "byok",
    'type="actual"',
    'type="upstream"',
    'type=~"actual|upstream"',
    "llm:cost_discrepancy:rate5m",
    "openai_usage_reconciliation_last_success_timestamp_seconds",
    "ai_usage_",
    "ai_subscription_",
    "llm_external_",
    "gateway_subscription_quota_used_ratio",
  ]) {
    expect(serialized.toLowerCase()).not.toContain(retired.toLowerCase());
  }
  expect(alertNamed("LlmGatewaySubscriptionQuotaHigh")).toBeUndefined();
});

test("alerts on live and provider-billed LLM spend", () => {
  for (const [name, severity] of [
    ["LlmDailySpendHigh", "warning"],
    ["LlmDailySpendCritical", "critical"],
    ["LlmBilledSpendHigh", "warning"],
    ["LlmBilledSpendCritical", "critical"],
    ["LlmBilledWeeklySpendHigh", "warning"],
    ["LlmBilledWeeklySpendCritical", "critical"],
    ["LlmUnattributedBilledSpendHigh", "warning"],
    ["LlmLongContextSpendHigh", "warning"],
    ["LlmWorkloadCostSpike", "warning"],
    ["LlmBilledProjectCapApproaching", "warning"],
    ["LlmBilledProjectCapExceeded", "critical"],
    ["LlmBilledReconciliationStale", "warning"],
    ["LlmSubscriptionCreditWarning", "warning"],
    ["TemporalAiProviderBudgetDeferred", "warning"],
  ] as const) {
    expect(alertNamed(name)?.labels).toEqual({ severity, category: "llm" });
  }

  // The critical tier must sit above the warning tier, or the warning alert is
  // unreachable and the ceiling silently becomes a single threshold.
  expect(LLM_DAILY_SPEND_CRITICAL_USD).toBeGreaterThan(
    LLM_DAILY_SPEND_WARNING_USD,
  );
  expect(LLM_WEEKLY_SPEND_CRITICAL_USD).toBeGreaterThan(
    LLM_WEEKLY_SPEND_WARNING_USD,
  );
  for (const [name, ceiling] of [
    ["LlmDailySpendHigh", LLM_DAILY_SPEND_WARNING_USD],
    ["LlmBilledSpendHigh", LLM_DAILY_SPEND_WARNING_USD],
    ["LlmDailySpendCritical", LLM_DAILY_SPEND_CRITICAL_USD],
    ["LlmBilledSpendCritical", LLM_DAILY_SPEND_CRITICAL_USD],
    ["LlmBilledWeeklySpendHigh", LLM_WEEKLY_SPEND_WARNING_USD],
    ["LlmBilledWeeklySpendCritical", LLM_WEEKLY_SPEND_CRITICAL_USD],
    ["LlmUnattributedBilledSpendHigh", LLM_UNATTRIBUTED_WEEKLY_GAP_USD],
    ["LlmLongContextSpendHigh", LLM_LONG_CONTEXT_DAILY_WARNING_USD],
  ] as const) {
    expect(alertNamed(name)?.expr?.value).toContain(`> ${ceiling.toString()}`);
  }

  // Live alerts price provider-reported tokens from the catalog; billed alerts
  // read what the providers report they will charge. Mixing the two in one
  // expression would double count.
  for (const liveAlert of [
    "LlmDailySpendHigh",
    "LlmDailySpendCritical",
    "LlmWorkloadCostSpike",
  ]) {
    const expr = alertNamed(liveAlert)?.expr?.value;
    expect(expr).toContain('llm_cost_usd_total{type="catalog"}');
    expect(expr).not.toContain("llm_billed_cost_usd");
    // These series carry `pod`, so the per-workload sum must collapse pod
    // lifetimes across a deploy rather than keep only one of them.
    expect(expr).toContain("sum by (service, workload, model)");
  }
  for (const billedAlert of ["LlmBilledSpendHigh", "LlmBilledSpendCritical"]) {
    const expr = alertNamed(billedAlert)?.expr?.value;
    expect(expr).toContain('llm_billed_cost_usd{window="today"}');
    expect(expr).not.toContain("llm_cost_usd_total");
  }

  const unattributedExpr = alertNamed("LlmUnattributedBilledSpendHigh")?.expr
    ?.value;
  expect(unattributedExpr).toContain('llm_billed_cost_usd{window="7d"}');
  expect(unattributedExpr).toContain(
    'gateway_llm_cost_usd_total{billing_mode="api"}',
  );
  expect(unattributedExpr).toContain('llm_cost_usd_total{type="catalog"}');
  expect(unattributedExpr).not.toContain("llm_external_cost_usd_total");

  // The spike alert needs both halves: a ratio alone fires on any burst from a
  // workload that costs fractions of a cent.
  const spike = alertNamed("LlmWorkloadCostSpike")?.expr?.value;
  expect(spike).toContain(`> ${LLM_WORKLOAD_SPIKE_RATIO.toString()} *`);
  expect(spike).toContain(
    `* 3600 > ${LLM_WORKLOAD_SPIKE_FLOOR_USD_PER_HOUR.toString()}`,
  );
});

test("alerts when active API projects approach or exceed their monthly cap", () => {
  const capApproaching = alertNamed("LlmBilledProjectCapApproaching");
  expect(capApproaching?.for).toBe("15m");
  expect(capApproaching?.expr?.value).toContain(
    'llm_billed_cost_usd{account_status="active",window="mtd"}',
  );
  expect(capApproaching?.expr?.value).toContain(
    'llm_billed_project_cap_usd{cap_status="api-managed"}',
  );
  expect(capApproaching?.expr?.value).toContain(
    `>= ${LLM_BILLED_PROJECT_CAP_WARNING_RATIO.toString()}`,
  );
  expect(capApproaching?.expr?.value).toContain("< 1");

  const capExceeded = alertNamed("LlmBilledProjectCapExceeded");
  expect(capExceeded?.for).toBe("5m");
  expect(capExceeded?.expr?.value).toContain(
    'llm_billed_cost_usd{account_status="active",window="mtd"}',
  );
  expect(capExceeded?.expr?.value).toContain(
    ">= on(provider, account_id, account) group_left()",
  );
  expect(capExceeded?.expr?.value).toContain(
    'llm_billed_project_cap_usd{cap_status="api-managed"}',
  );
});

test("keeps a budget deferral attributable to its workload and provider code", () => {
  const deferred = alertNamed("TemporalAiProviderBudgetDeferred")?.expr?.value;
  expect(deferred).toContain("sum by (workload, code)");
  expect(deferred).toContain(
    "increase(temporal_ai_provider_budget_deferred_total[1h])",
  );
});

test("detects a billed reconciliation that stopped succeeding", () => {
  const stale = alertNamed("LlmBilledReconciliationStale")?.expr?.value;
  // The worker scrape is identified by container, not by a pod-name regex
  // that breaks on the next ReplicaSet hash format.
  expect(stale).toContain(
    'namespace="temporal",container="temporal-billing-worker"',
  );
  expect(stale).not.toContain("pod=~");
  expect(stale).toContain(
    "llm_billed_reconciliation_last_success_timestamp_seconds",
  );
  // Check each expected provider separately: one healthy provider's series
  // must not mask a provider that has never successfully reconciled.
  expect(stale).toContain('provider="openai"');
  expect(stale).toContain('provider="anthropic"');
  expect(String(stale).match(/absent\(/g)).toHaveLength(2);
  // The uptime side has no provider label; a plain `and` would never match.
  expect(stale).toContain("and on()");
});

test("alerts on the metric that the daily check of budget totals counts", async () => {
  const metric = "llm_budget_totals_mismatches_total";
  expect(alertNamed("LlmGatewayBudgetTotalsWrong")?.expr?.value).toContain(
    metric,
  );
  expect(await Bun.file(TEMPORAL_BUDGET_TOTALS_CHECK).text()).toContain(
    `"${metric}"`,
  );
});

test("alerts on budget and rate-limit rejections but not on kill switches or ACLs", async () => {
  const budgetExpr = alertNamed("LlmGatewayBudgetRejected")?.expr?.value;
  expect(budgetExpr).toContain("sum by (provider, caller)");
  expect(budgetExpr).toContain(
    'increase(gateway_budget_rejected_total{reason=~"budget_daily|budget_weekly|budget_monthly|budget_provider|budget_global|rpm_limit|tpm_limit"}[15m])',
  );
  const rejectionsRs = await Bun.file(GATEWAY_REJECTIONS_RS).text();
  for (const reason of LLM_GATEWAY_LIMIT_REASONS) {
    expect(rejectionsRs).toContain(`"${reason}"`);
  }
});

test("alerts early when gateway budgets cross soft limits or 75%/90% utilization", () => {
  expect(LLM_GATEWAY_BUDGET_CRITICAL_RATIO).toBeGreaterThan(
    LLM_GATEWAY_BUDGET_WARNING_RATIO,
  );
  const softLimit = alertNamed("LlmGatewayBudgetSoftLimitExceeded");
  expect(softLimit?.labels).toEqual({ severity: "warning", category: "llm" });
  expect(softLimit?.expr?.value).toContain(
    "sum by (provider, caller, scope, period)",
  );
  expect(softLimit?.expr?.value).toContain(
    "increase(gateway_budget_soft_limit_exceeded_total[15m])",
  );

  const utilHigh = alertNamed("LlmGatewayBudgetUtilizationHigh");
  expect(utilHigh?.labels).toEqual({ severity: "warning", category: "llm" });
  expect(utilHigh?.for).toBe("5m");
  expect(utilHigh?.expr?.value).toContain(
    `>= ${LLM_GATEWAY_BUDGET_WARNING_RATIO.toString()}`,
  );
  expect(utilHigh?.expr?.value).toContain(
    `< ${LLM_GATEWAY_BUDGET_CRITICAL_RATIO.toString()}`,
  );

  const utilCritical = alertNamed("LlmGatewayBudgetUtilizationCritical");
  expect(utilCritical?.labels).toEqual({
    severity: "critical",
    category: "llm",
  });
  expect(utilCritical?.for).toBe("5m");
  expect(utilCritical?.expr?.value).toContain(
    `>= ${LLM_GATEWAY_BUDGET_CRITICAL_RATIO.toString()}`,
  );
});

test("covers llm-gateway recording and alert rules using exact metrics from metrics.rs", async () => {
  const rules = allRules();
  const serialized = JSON.stringify(getLlmRuleGroups());

  for (const recordName of [
    "gateway_llm:requests:rate5m",
    "gateway_llm:cost_usd:rate5m",
    "gateway_llm:request_duration:p95_5m",
  ]) {
    expect(rules.some((rule) => rule?.record === recordName)).toBe(true);
  }

  for (const [name, severity] of [
    ["LlmGatewayHighErrorRate", "warning"],
    ["LlmGatewayBudgetSoftLimitExceeded", "warning"],
    ["LlmGatewayBudgetUtilizationHigh", "warning"],
    ["LlmGatewayBudgetUtilizationCritical", "critical"],
    ["LlmGatewayBudgetRejected", "warning"],
    ["LlmGatewayUpstreamQuotaRejected", "warning"],
    ["LlmGatewayApiDailySpendHigh", "warning"],
    ["LlmGatewayArchiveBodiesCut", "warning"],
    ["LlmGatewayBudgetTotalsWrong", "warning"],
  ] as const) {
    const rule = alertNamed(name);
    expect(rule?.labels).toEqual({ severity, category: "llm" });
  }

  // Avoid apostrophes alongside escaped Go templates (breaks Helm YAML parsing).
  for (const rule of rules) {
    for (const value of Object.values(rule?.annotations ?? {})) {
      if (value.includes('{{ "{{" }}')) {
        expect(value).not.toContain("'");
      }
    }
  }

  const errorRateExpr = alertNamed("LlmGatewayHighErrorRate")?.expr?.value;
  expect(errorRateExpr).toContain(
    'gateway_llm_requests_total{billing_mode="api",status=~"5.."}',
  );
  expect(errorRateExpr).toContain(
    'gateway_llm_requests_total{billing_mode="api"}',
  );
  expect(errorRateExpr).not.toContain("sum by (provider, billing_mode)");
  expect(errorRateExpr).toContain(
    `> ${LLM_GATEWAY_ERROR_RATE_WARNING_RATIO.toString()}`,
  );
  expect(errorRateExpr).toContain(
    `>= ${LLM_GATEWAY_MIN_REQUESTS_FOR_ERROR_RATE.toString()}`,
  );
  expect(alertNamed("LlmGatewayHighErrorRate")?.for).toBe("5m");

  const upstreamQuotaExpr = alertNamed("LlmGatewayUpstreamQuotaRejected")?.expr
    ?.value;
  expect(upstreamQuotaExpr).toContain("sum by (provider, caller)");
  expect(upstreamQuotaExpr).toContain(
    'increase(gateway_llm_requests_total{billing_mode="api",status="429"}[15m])',
  );
  expect(upstreamQuotaExpr).toContain(
    `>= ${LLM_GATEWAY_UPSTREAM_QUOTA_MIN_REJECTIONS.toString()}`,
  );
  expect(alertNamed("LlmGatewayUpstreamQuotaRejected")?.for).toBe("5m");

  const spendExpr = alertNamed("LlmGatewayApiDailySpendHigh")?.expr?.value;
  expect(spendExpr).toContain('gateway_llm_cost_usd_total{billing_mode="api"}');
  expect(spendExpr).toContain(`> ${LLM_DAILY_SPEND_WARNING_USD.toString()}`);

  // Cross-check every queried `gateway_*` metric against `packages/llm-gateway/src/metrics.rs`.
  const bodyMemoryRs = await Bun.file(GATEWAY_BODY_MEMORY_RS).text();
  const metricsRs = `${await Bun.file(GATEWAY_METRICS_RS).text()}${bodyMemoryRs}`;
  const registeredBases = new Set(
    Array.from(
      metricsRs.matchAll(/registry\.register\(\s*"([^"]+)"/gu),
      (match) => match[1] ?? "",
    ),
  );
  expect(registeredBases.size).toBe(16);

  const queriedMetrics = new Set(
    rules.flatMap((rule) => {
      const expr = String(rule?.expr?.value ?? "");
      return Array.from(
        expr.matchAll(/\b(gateway_[a-z0-9_]+)\b/gu),
        (match) => match[1] ?? "",
      );
    }),
  );
  expect(queriedMetrics.size).toBeGreaterThan(0);

  for (const metric of queriedMetrics) {
    const base = metric.replace(/(?:_total|_bucket|_sum|_count)$/u, "");
    expect(registeredBases).toContain(base);
  }

  const bodyCutRs = await Bun.file(GATEWAY_BODY_CUT_RS).text();
  for (const reason of LLM_GATEWAY_BODY_CUT_REASONS) {
    expect(bodyCutRs).toContain(`"${reason}"`);
  }

  // Never query unemitted draft metric prefixes.
  expect(serialized).not.toContain("llm_gateway_");
});
