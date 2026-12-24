import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { llmGatewayArchiveBodiesCutRule } from "./llm-gateway/archive.ts";
import { escapePrometheusTemplate } from "./shared.ts";

/**
 * Daily spend ceilings for `llm_cost_usd_total`, in USD.
 *
 * Anchored on the fleet's measured distribution, not on a guess: a 7-day mean
 * of ~$8.20/day and a worst observed rolling 24h of ~$20.80.
 * Warning sits at roughly 2x that worst real day and 5x the mean; critical at
 * roughly 3.5x the worst day and 9x the mean.
 *
 * The headroom is deliberate. These exist to catch a runaway agent loop or a
 * model-pin change -- an order-of-magnitude event -- not to police normal
 * variance, and normal variance here is already a 4x spread between a quiet day
 * and a busy one. Tightening them toward the mean would page on a busy Sunday.
 *
 * Re-derive rather than nudge these if the fleet's shape changes:
 *   max_over_time(<LIVE_COST_24H>[7d:1h])
 *
 * The same ceilings apply to the live series and to the provider-billed
 * series; they measure the same money from two directions.
 */
export const LLM_DAILY_SPEND_WARNING_USD = 40;
export const LLM_DAILY_SPEND_CRITICAL_USD = 75;

/**
 * Rolling 7-day provider-billed spend ceilings, in USD.
 *
 * Daily ceilings ($40/$75) catch acute spikes, while a steady $10-$14/day
 * background bleed ($300+/month) stays under $40/day indefinitely. These
 * weekly ceilings bound sustained burn across both in-cluster and external
 * API keys.
 */
export const LLM_WEEKLY_SPEND_WARNING_USD = 50;
export const LLM_WEEKLY_SPEND_CRITICAL_USD = 100;

/**
 * Maximum 7-day gap between provider-billed spend and instrumented spend
 * (`gateway_llm_cost_usd_total` and `llm_cost_usd_total`) before alerting on
 * unattributed external usage (e.g., an uninstrumented script or rogue key).
 */
export const LLM_UNATTRIBUTED_WEEKLY_GAP_USD = 25;

/**
 * Daily spend ceiling for Anthropic 200k-1M long-context usage per API key and
 * model, catching sessions whose context grows past 200k tokens.
 */
export const LLM_LONG_CONTEXT_DAILY_WARNING_USD = 5;

/**
 * A workload must both spike relative to its own daily rate AND clear this
 * hourly floor before it alerts. Without the floor, a workload that normally
 * costs fractions of a cent trips the ratio on any burst of ordinary traffic.
 */
export const LLM_WORKLOAD_SPIKE_RATIO = 5;
export const LLM_WORKLOAD_SPIKE_FLOOR_USD_PER_HOUR = 0.5;

/**
 * LLM Gateway 5xx error ratio threshold and minimum 5m request floor (API mode).
 *
 * Requiring a minimum request count prevents a single failed request on a
 * quiet API provider from firing a 100% error-rate alert.
 */
export const LLM_GATEWAY_ERROR_RATE_WARNING_RATIO = 0.05;
export const LLM_GATEWAY_MIN_REQUESTS_FOR_ERROR_RATE = 5;

/**
 * Provider-billed monthly project cap utilization ratio (0.0 to 1.0) above
 * which a warning fires before hard spend-cap rejections begin.
 */
export const LLM_BILLED_PROJECT_CAP_WARNING_RATIO = 0.85;

/**
 * Least 7-day billed spend, in USD, for a project's cap to matter. A retired
 * project keeps its month-to-date total until the month ends, but no caller is
 * left for the cap to reject. LlmGatewayUpstreamQuotaRejected covers a project
 * whose cap has already stopped its spend.
 */
export const LLM_BILLED_PROJECT_IN_USE_WEEKLY_USD = 1;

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

/**
 * Minimum number of upstream HTTP 429 responses on API-billed gateway traffic
 * over 15 minutes before alerting on sustained quota/spend-limit rejections.
 */
export const LLM_GATEWAY_UPSTREAM_QUOTA_MIN_REJECTIONS = 3;

/**
 * Live LLM cost, as one expression every live cost alert is built from.
 *
 * Providers return tokens, never dollars, so the live series is always the
 * catalog price applied to provider-reported usage (`type="catalog"`). It is
 * fast -- it moves within a scrape of the request -- but it cannot see
 * complimentary data-sharing tokens or uninstrumented traffic such as Codex and
 * voice. The provider-billed series covers those, an hour late.
 *
 * The inner `sum` is load-bearing. These series carry `pod` and `instance`, so
 * a deploy inside the window leaves two counter series per workload; summing
 * collapses those lifetimes instead of keeping only one of them.
 */
function liveCost(input: {
  aggregation: "increase" | "rate";
  window: string;
}): string {
  return `sum by (service, workload, model) (${input.aggregation}(llm_cost_usd_total{type="catalog"}[${input.window}]))`;
}

/** Fleet-wide live spend over 24h, for the daily ceilings. */
const LIVE_COST_24H = `sum(${liveCost({ aggregation: "increase", window: "24h" })})`;

/** Live spend per workload, for the spike comparison. */
function liveCostByWorkload(window: string): string {
  return `sum by (service, workload) (${liveCost({ aggregation: "rate", window })})`;
}

/**
 * Provider-billed spend for the current UTC day, across every provider
 * account. This is what the providers will actually charge, net of OpenAI's
 * complimentary data-sharing tokens, so it can sit well below the live series.
 */
const BILLED_COST_TODAY = 'sum(llm_billed_cost_usd{window="today"})';
const BILLED_COST_7D = 'sum(llm_billed_cost_usd{window="7d"})';
// The billing worker refreshes these in-memory gauges hourly, so a rollout
// drops them until the next run. Look back over two runs: a project over its
// cap must not read as recovered because its worker was replaced.
function billedByAccount(window: "7d" | "mtd"): string {
  return `max by (provider, account_id, account) (last_over_time(llm_billed_cost_usd{account_status="active",window="${window}"}[2h]))`;
}
const BILLED_MTD_ACTIVE_BY_ACCOUNT = `(${billedByAccount("mtd")} and on(provider, account_id, account) (${billedByAccount("7d")} >= ${LLM_BILLED_PROJECT_IN_USE_WEEKLY_USD.toString()}))`;
const BILLED_PROJECT_CAP_BY_ACCOUNT =
  'max by (provider, account_id, account) (last_over_time(llm_billed_project_cap_usd{cap_status="api-managed"}[2h])) > 0';
const BILLED_PROJECT_CAP_RATIO = `(${BILLED_MTD_ACTIVE_BY_ACCOUNT} / on(provider, account_id, account) group_left() (${BILLED_PROJECT_CAP_BY_ACCOUNT}))`;
const LIVE_COST_7D = `sum(${liveCost({ aggregation: "increase", window: "7d" })})`;
const GATEWAY_API_COST_7D =
  'sum(sum by (provider, model, caller) (increase(gateway_llm_cost_usd_total{billing_mode="api"}[7d])))';

const BILLING_WORKER =
  'namespace="temporal",container="temporal-billing-worker"';
const BILLED_RECONCILIATION_STALE_SECONDS = 7200;
const BILLED_RECONCILIATION_PROVIDERS = ["openai", "anthropic"] as const;
const BILLED_RECONCILIATION_SUCCESS = `llm_billed_reconciliation_last_success_timestamp_seconds{${BILLING_WORKER}}`;
const BILLED_RECONCILIATION_MISSING_PROVIDER =
  BILLED_RECONCILIATION_PROVIDERS.map(
    (provider) =>
      `absent(llm_billed_reconciliation_last_success_timestamp_seconds{${BILLING_WORKER},provider="${provider}"})`,
  ).join(" or ");

type LlmRule = NonNullable<PrometheusRuleSpecGroups["rules"]>[number];

function getLlmRecordingRules(): LlmRule[] {
  return [
    {
      record: "llm:requests:rate5m",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        "sum by (service, workload, provider, model, outcome) (rate(llm_requests_total[5m]))",
      ),
    },
    {
      record: "llm:cost_usd:rate5m",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        "sum by (service, workload, provider, model, type) (rate(llm_cost_usd_total[5m]))",
      ),
    },
    {
      record: "llm:request_duration:p95_5m",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        "histogram_quantile(0.95, sum by (le, service, workload, provider, model) (rate(llm_request_duration_seconds_bucket[5m])))",
      ),
    },
    {
      record: "gateway_llm:requests:rate5m",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        "sum by (provider, model, billing_mode, caller, status) (rate(gateway_llm_requests_total[5m]))",
      ),
    },
    {
      record: "gateway_llm:cost_usd:rate5m",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        "sum by (provider, model, billing_mode, caller) (rate(gateway_llm_cost_usd_total[5m]))",
      ),
    },
    {
      record: "gateway_llm:request_duration:p95_5m",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        "histogram_quantile(0.95, sum by (le, provider, billing_mode) (rate(gateway_llm_request_duration_seconds_bucket[5m])))",
      ),
    },
  ];
}

function getLlmSpendAlertRules(): LlmRule[] {
  return [
    {
      alert: "TemporalAiProviderBudgetDeferred",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        "sum by (workload, code) (increase(temporal_ai_provider_budget_deferred_total[1h])) > 0",
      ),
      labels: { severity: "warning", category: "llm" },
      annotations: {
        summary: escapePrometheusTemplate(
          "OpenAI budget deferred Temporal workload {{ $labels.workload }}",
        ),
        description: escapePrometheusTemplate(
          "OpenAI deferred new work with {{ $labels.code }} in the last hour. Check the workload project cap in Hub Ops AI and remaining credits in the provider billing console.",
        ),
      },
    },
    {
      alert: "LlmBilledReconciliationStale",
      // Gated on worker uptime so a fresh pod, whose gauges start empty,
      // has two hourly runs to succeed before this fires. `absent` covers a
      // provider that has never succeeded; check each expected provider
      // independently so one healthy provider cannot mask the other. `on()`
      // is needed because the uptime side carries no provider label.
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `(time() - max(temporal_worker_app_process_start_time_seconds{${BILLING_WORKER}})) > ${BILLED_RECONCILIATION_STALE_SECONDS.toString()} and on() (((time() - max by (provider) (${BILLED_RECONCILIATION_SUCCESS})) > ${BILLED_RECONCILIATION_STALE_SECONDS.toString()}) or ${BILLED_RECONCILIATION_MISSING_PROVIDER})`,
      ),
      for: "5m",
      labels: { severity: "warning", category: "llm" },
      annotations: {
        summary: "Provider-billed LLM cost reconciliation is stale",
        description:
          "The Temporal billing worker has run for over 2 hours without reconciling both OpenAI and Anthropic billed spend, leaving provider-billed cost alerts blind. Check the temporal-billing-worker logs, Temporal poller status, and OpenAI/Anthropic admin API keys.",
      },
    },
    {
      alert: "LlmStructuredOutputExhausted",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        'sum(increase(llm_structured_output_attempts_total{outcome="exhausted"}[15m])) > 0',
      ),
      labels: { severity: "warning", category: "llm" },
      annotations: {
        summary: "LLM structured output failed all validation retries",
        description:
          "An LLM structured-output call exhausted all schema validation and repair attempts in the last 15 minutes, failing the caller task after incurring token charges. Inspect the correlated trace span and redacted output archive before retrying any side-effecting workflow.",
      },
    },
    {
      alert: "LlmDailySpendHigh",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `${LIVE_COST_24H} > ${LLM_DAILY_SPEND_WARNING_USD.toString()}`,
      ),
      for: "15m",
      labels: { severity: "warning", category: "llm" },
      annotations: {
        summary: `Rolling 24h LLM spend exceeded $${LLM_DAILY_SPEND_WARNING_USD.toString()} warning ceiling`,
        description: escapePrometheusTemplate(
          `Catalog-priced 24-hour LLM token spend reached \${{ $value | humanize }}, crossing the $${LLM_DAILY_SPEND_WARNING_USD.toString()} warning threshold. Check the AI Provider Grafana dashboard by workload and model to spot unexpected usage growth.`,
        ),
      },
    },
    {
      alert: "LlmDailySpendCritical",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `${LIVE_COST_24H} > ${LLM_DAILY_SPEND_CRITICAL_USD.toString()}`,
      ),
      for: "15m",
      labels: { severity: "critical", category: "llm" },
      annotations: {
        summary: `Rolling 24h LLM spend exceeded $${LLM_DAILY_SPEND_CRITICAL_USD.toString()} critical ceiling`,
        description: escapePrometheusTemplate(
          `Catalog-priced 24-hour LLM token spend reached \${{ $value | humanize }}, exceeding the $${LLM_DAILY_SPEND_CRITICAL_USD.toString()} critical ceiling and indicating a likely runaway loop or model-pin regression. Identify the top workload on the AI Provider dashboard and disable its feature flag to stop spend immediately.`,
        ),
      },
    },
    {
      alert: "LlmBilledSpendHigh",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `${BILLED_COST_TODAY} > ${LLM_DAILY_SPEND_WARNING_USD.toString()}`,
      ),
      for: "15m",
      labels: { severity: "warning", category: "llm" },
      annotations: {
        summary: `Provider-billed LLM spend today exceeded $${LLM_DAILY_SPEND_WARNING_USD.toString()} warning ceiling`,
        description: escapePrometheusTemplate(
          `OpenAI and Anthropic report \${{ $value | humanize }} in billed spend for the current UTC day, crossing the $${LLM_DAILY_SPEND_WARNING_USD.toString()} warning threshold. Compare billed spend against live catalog spend on the AI Provider dashboard to see whether instrumented workloads or external usage like Codex and voice are driving costs.`,
        ),
      },
    },
    {
      alert: "LlmBilledSpendCritical",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `${BILLED_COST_TODAY} > ${LLM_DAILY_SPEND_CRITICAL_USD.toString()}`,
      ),
      for: "15m",
      labels: { severity: "critical", category: "llm" },
      annotations: {
        summary: `Provider-billed LLM spend today exceeded $${LLM_DAILY_SPEND_CRITICAL_USD.toString()} critical ceiling`,
        description: escapePrometheusTemplate(
          `OpenAI and Anthropic report \${{ $value | humanize }} in billed spend for the current UTC day, exceeding the $${LLM_DAILY_SPEND_CRITICAL_USD.toString()} critical threshold and risking hard provider spend-cap failures. Identify the responsible account or workload on the AI Provider dashboard and throttle or disable it before requests start failing.`,
        ),
      },
    },
    {
      alert: "LlmBilledWeeklySpendHigh",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `${BILLED_COST_7D} > ${LLM_WEEKLY_SPEND_WARNING_USD.toString()}`,
      ),
      for: "30m",
      labels: { severity: "warning", category: "llm" },
      annotations: {
        summary: `Trailing 7-day provider-billed LLM spend exceeded $${LLM_WEEKLY_SPEND_WARNING_USD.toString()} warning ceiling`,
        description: escapePrometheusTemplate(
          `OpenAI and Anthropic report \${{ $value | humanize }} in trailing 7-day billed spend, exceeding the $${LLM_WEEKLY_SPEND_WARNING_USD.toString()} weekly warning threshold. Check the Billed Cost by API Key and Model panel on the AI Provider dashboard to inspect sustained background burn.`,
        ),
      },
    },
    {
      alert: "LlmBilledWeeklySpendCritical",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `${BILLED_COST_7D} > ${LLM_WEEKLY_SPEND_CRITICAL_USD.toString()}`,
      ),
      for: "30m",
      labels: { severity: "critical", category: "llm" },
      annotations: {
        summary: `Trailing 7-day provider-billed LLM spend exceeded $${LLM_WEEKLY_SPEND_CRITICAL_USD.toString()} critical ceiling`,
        description: escapePrometheusTemplate(
          `OpenAI and Anthropic report \${{ $value | humanize }} in trailing 7-day billed spend, exceeding the $${LLM_WEEKLY_SPEND_CRITICAL_USD.toString()} weekly critical ceiling. Inspect the Billed Cost by API Key and Model panel on the AI Provider dashboard and pause or cap the offending key immediately.`,
        ),
      },
    },
    {
      alert: "LlmUnattributedBilledSpendHigh",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `(${BILLED_COST_7D} - (${GATEWAY_API_COST_7D} or vector(0))) > ${LLM_UNATTRIBUTED_WEEKLY_GAP_USD.toString()} and (${BILLED_COST_7D} - (${LIVE_COST_7D} or vector(0))) > ${LLM_UNATTRIBUTED_WEEKLY_GAP_USD.toString()}`,
      ),
      for: "30m",
      labels: { severity: "warning", category: "llm" },
      annotations: {
        summary: `Unattributed 7-day provider-billed LLM spend exceeded $${LLM_UNATTRIBUTED_WEEKLY_GAP_USD.toString()}`,
        description: escapePrometheusTemplate(
          `Provider-billed 7-day LLM spend exceeds instrumented gateway and runtime telemetry by \${{ $value | humanize }}. Inspect the Billed Cost by API Key and Model panel on the AI Provider dashboard to identify the uninstrumented key or script.`,
        ),
      },
    },
    {
      alert: "LlmLongContextSpendHigh",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `sum by (provider, account, api_key, model) (llm_billed_key_cost_usd{context_window="200k-1M",window="today"}) > ${LLM_LONG_CONTEXT_DAILY_WARNING_USD.toString()}`,
      ),
      for: "30m",
      labels: { severity: "warning", category: "llm" },
      annotations: {
        summary: escapePrometheusTemplate(
          "LLM key {{ $labels.api_key }} exceeded daily 200k-1M long-context spend threshold",
        ),
        description: escapePrometheusTemplate(
          `API key {{ $labels.api_key }} in {{ $labels.account }} spent \${{ $value | humanize }} today in the 200k-1M context tier on {{ $labels.model }}. Check for a long-running session failing to compact below 200k tokens.`,
        ),
      },
    },
    {
      alert: "LlmWorkloadCostSpike",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `${liveCostByWorkload("1h")} > ${LLM_WORKLOAD_SPIKE_RATIO.toString()} * ${liveCostByWorkload("24h")} and ${liveCostByWorkload("1h")} * 3600 > ${LLM_WORKLOAD_SPIKE_FLOOR_USD_PER_HOUR.toString()}`,
      ),
      for: "15m",
      labels: { severity: "warning", category: "llm" },
      annotations: {
        // No apostrophes in an annotation that also carries escaped Go
        // templates. An apostrophe plus the double quotes that
        // escapePrometheusTemplate emits forces the YAML emitter into
        // double-quoted style, which backslash-escapes those quotes; Helm
        // then fails to parse `{{ \"{{\" }}` with "unexpected \\ in
        // command" and every chart render breaks.
        summary: escapePrometheusTemplate(
          "LLM workload {{ $labels.workload }} cost spiked above baseline",
        ),
        description: escapePrometheusTemplate(
          "Workload {{ $labels.workload }} in {{ $labels.service }} is spending more than 5x its 24-hour average rate, risking unexpected LLM charges. Compare request rate against token cost on the AI Provider dashboard to check for traffic spikes, oversized prompts, or model changes.",
        ),
      },
    },
  ];
}

function getLlmCapAndGatewayAlertRules(): LlmRule[] {
  return [
    {
      alert: "LlmBilledProjectCapApproaching",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `${BILLED_PROJECT_CAP_RATIO} >= ${LLM_BILLED_PROJECT_CAP_WARNING_RATIO.toString()} and ${BILLED_PROJECT_CAP_RATIO} < 1`,
      ),
      for: "15m",
      labels: { severity: "warning", category: "llm" },
      annotations: {
        summary: escapePrometheusTemplate(
          "API project {{ $labels.account }} approaching monthly cap",
        ),
        description: escapePrometheusTemplate(
          "Monthly billed spend for {{ $labels.provider }} project {{ $labels.account }} reached {{ $value | humanizePercentage }} of its API-managed cap. Inspect spend by workload and key on Hub AI and the AI Provider dashboard before hard cap rejections begin.",
        ),
      },
    },
    {
      alert: "LlmBilledProjectCapExceeded",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `${BILLED_MTD_ACTIVE_BY_ACCOUNT} >= on(provider, account_id, account) group_left() (${BILLED_PROJECT_CAP_BY_ACCOUNT})`,
      ),
      for: "5m",
      labels: { severity: "critical", category: "llm" },
      annotations: {
        summary: escapePrometheusTemplate(
          "API project {{ $labels.account }} reached monthly spend cap",
        ),
        description: escapePrometheusTemplate(
          "Monthly billed spend for {{ $labels.provider }} project {{ $labels.account }} reached ${{ $value | humanize }}, meeting or exceeding its API-managed monthly cap. Requests using this project will fail until the cap is raised or traffic is moved.",
        ),
      },
    },
    {
      alert: "LlmGatewayHighErrorRate",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `(sum by (provider) (rate(gateway_llm_requests_total{billing_mode="api",status=~"5.."}[5m])) / sum by (provider) (rate(gateway_llm_requests_total{billing_mode="api"}[5m]))) > ${LLM_GATEWAY_ERROR_RATE_WARNING_RATIO.toString()} and sum by (provider) (increase(gateway_llm_requests_total{billing_mode="api"}[5m])) >= ${LLM_GATEWAY_MIN_REQUESTS_FOR_ERROR_RATE.toString()}`,
      ),
      for: "5m",
      labels: { severity: "warning", category: "llm" },
      annotations: {
        summary: escapePrometheusTemplate(
          "LLM Gateway API 5xx error rate elevated for {{ $labels.provider }}",
        ),
        description: escapePrometheusTemplate(
          "LLM Gateway returned 5xx responses on {{ $value | humanizePercentage }} of API requests to {{ $labels.provider }} over the last 5 minutes. Check llm-gateway pod logs, provider status, and the LLM Gateway row on the AI Provider dashboard.",
        ),
      },
    },
    {
      alert: "LlmGatewayBudgetRejected",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `sum by (provider, caller) (increase(gateway_budget_rejected_total{reason=~"${LLM_GATEWAY_LIMIT_REASONS.join("|")}"}[15m])) > 0`,
      ),
      labels: { severity: "warning", category: "llm" },
      annotations: {
        summary: escapePrometheusTemplate(
          "LLM Gateway rejected {{ $labels.caller }} on {{ $labels.provider }}",
        ),
        description: escapePrometheusTemplate(
          "LLM Gateway rejected {{ $value | humanize }} requests from {{ $labels.caller }} to {{ $labels.provider }} in the last 15 minutes due to budgets or rate limits. The reason label on gateway_budget_rejected_total names the limit; budget_provider and budget_global are shared by every virtual key. Inspect limits and spend in Hub Ops AI and the LLM Gateway row on the AI Provider dashboard.",
        ),
      },
    },
    {
      alert: "LlmGatewayUpstreamQuotaRejected",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `sum by (provider, caller) (increase(gateway_llm_requests_total{billing_mode="api",status="429"}[15m])) >= ${LLM_GATEWAY_UPSTREAM_QUOTA_MIN_REJECTIONS.toString()}`,
      ),
      for: "5m",
      labels: { severity: "warning", category: "llm" },
      annotations: {
        summary: escapePrometheusTemplate(
          "LLM Gateway API {{ $labels.caller }} hit {{ $labels.provider }} 429s",
        ),
        description: escapePrometheusTemplate(
          "Upstream API provider {{ $labels.provider }} returned {{ $value | humanize }} HTTP 429 responses for {{ $labels.caller }} over the last 15 minutes, indicating sustained rate limits, spend-cap hits, or exhausted credits. Inspect project caps in Hub AI and the LLM Gateway row on the AI Provider dashboard.",
        ),
      },
    },
    {
      alert: "LlmGatewayApiDailySpendHigh",
      expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
        `sum(sum by (provider, model, caller) (increase(gateway_llm_cost_usd_total{billing_mode="api"}[24h]))) > ${LLM_DAILY_SPEND_WARNING_USD.toString()}`,
      ),
      for: "15m",
      labels: { severity: "warning", category: "llm" },
      annotations: {
        summary: `Rolling 24h LLM Gateway API spend exceeded $${LLM_DAILY_SPEND_WARNING_USD.toString()} warning ceiling`,
        description: escapePrometheusTemplate(
          `LLM Gateway API-billed 24-hour spend reached \${{ $value | humanize }}, exceeding the $${LLM_DAILY_SPEND_WARNING_USD.toString()} warning threshold. Inspect Gateway Cost Burn on the AI Provider dashboard by provider and caller to identify unexpected usage.`,
        ),
      },
    },
  ];
}

export function getLlmRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    { name: "llm.recording", interval: "30s", rules: getLlmRecordingRules() },
    {
      name: "llm.alerts",
      interval: "30s",
      rules: [
        ...getLlmSpendAlertRules(),
        ...getLlmCapAndGatewayAlertRules(),
        llmGatewayArchiveBodiesCutRule,
      ],
    },
  ];
}
