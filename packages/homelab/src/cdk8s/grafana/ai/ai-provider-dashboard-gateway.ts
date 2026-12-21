import * as dashboard from "@grafana/grafana-foundation-sdk/dashboard";
import { createTimeseriesPanel } from "./ai-provider-dashboard-panels.ts";

/**
 * Adds the LLM Gateway observability row to the AI Provider Health dashboard.
 *
 * Every metric and label queried here matches `packages/llm-gateway/src/metrics.rs`
 * (scraped on `:7480/metrics` via the `llm-gateway` ServiceMonitor):
 * - `gateway_llm_requests_total{provider, model, billing_mode, caller, status}`
 * - `gateway_llm_request_duration_seconds_bucket{provider, model, billing_mode, caller, le}`
 * - `gateway_llm_tokens_total{provider, model, billing_mode, caller, token_type}`
 * - `gateway_llm_cost_usd_total{provider, model, billing_mode, caller}`
 * - `gateway_budget_rejected_total{provider, caller, reason}`
 * - `gateway_subscription_quota_used_ratio{provider, host, window_id}`
 * - `gateway_subscription_quota_reset_timestamp_seconds{provider, host, window_id}`
 * - `gateway_antigravity_quota_responses_total{rpc, status, shape}`
 */
export function addLlmGatewayPanels(
  builder: dashboard.DashboardBuilder,
  gatewayFilter: string,
): void {
  builder.withRow(
    new dashboard.RowBuilder("LLM Gateway").gridPos({
      x: 0,
      y: 107,
      w: 24,
      h: 1,
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Gateway Request Rate",
      description:
        "Requests per second routed through llm-gateway by provider, billing mode (api vs subscription), caller, and HTTP status.",
      targets: [
        {
          query: `sum by (provider, billing_mode, caller, status) (rate(gateway_llm_requests_total{${gatewayFilter}}[5m])) or on() vector(0)`,
          legend: "{{provider}} {{billing_mode}} {{caller}} ({{status}})",
        },
      ],
      gridPos: { x: 0, y: 108, w: 12, h: 8 },
      unit: "reqps",
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Gateway 5xx Error Ratio",
      description:
        "Share of llm-gateway requests returning 5xx responses over the trailing 5m, grouped by provider and billing mode. LlmGatewayHighErrorRate fires above 5%.",
      targets: [
        {
          query: `(sum by (provider, billing_mode) (rate(gateway_llm_requests_total{${gatewayFilter},status=~"5.."}[5m])) / clamp_min(sum by (provider, billing_mode) (rate(gateway_llm_requests_total{${gatewayFilter}}[5m])), 1e-9)) or on() vector(0)`,
          legend: "{{provider}} {{billing_mode}} 5xx ratio",
        },
      ],
      gridPos: { x: 12, y: 108, w: 12, h: 8 },
      unit: "percentunit",
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Gateway Request Latency (p50 & p95)",
      description:
        "Median and p95 end-to-end llm-gateway turn duration from gateway_llm_request_duration_seconds_bucket, by provider and billing mode.",
      targets: [
        {
          query: `histogram_quantile(0.5, sum by (le, provider, billing_mode) (rate(gateway_llm_request_duration_seconds_bucket{${gatewayFilter}}[5m])))`,
          legend: "p50 {{provider}} {{billing_mode}}",
        },
        {
          query: `histogram_quantile(0.95, sum by (le, provider, billing_mode) (rate(gateway_llm_request_duration_seconds_bucket{${gatewayFilter}}[5m])))`,
          legend: "p95 {{provider}} {{billing_mode}}",
        },
      ],
      gridPos: { x: 0, y: 116, w: 12, h: 8 },
      unit: "s",
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Gateway Token Throughput",
      description:
        "Tokens per second observed by llm-gateway across bounded token types (input, cached_input, cache_read, cache_write, output, reasoning).",
      targets: [
        {
          query: `sum by (provider, billing_mode, token_type) (rate(gateway_llm_tokens_total{${gatewayFilter}}[5m])) or on() vector(0)`,
          legend: "{{provider}} {{billing_mode}} {{token_type}}",
        },
      ],
      gridPos: { x: 12, y: 116, w: 12, h: 8 },
      unit: "ops",
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Gateway Cost Burn (24h)",
      description:
        "Rolling 24h catalog-priced USD spend through llm-gateway by provider, billing mode, and caller.",
      targets: [
        {
          query: `sum by (provider, billing_mode, caller) (increase(gateway_llm_cost_usd_total{${gatewayFilter}}[24h])) or on() vector(0)`,
          legend: "{{provider}} {{billing_mode}} {{caller}}",
        },
      ],
      gridPos: { x: 0, y: 124, w: 12, h: 8 },
      unit: "currencyUSD",
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Gateway Budget & Rate-Limit Rejections (15m)",
      description:
        "Requests rejected by llm-gateway virtual key hard budgets or RPM/TPM limits over the trailing 15m, grouped by provider and caller.",
      targets: [
        {
          query:
            'sum by (provider, caller) (increase(gateway_budget_rejected_total{provider=~"$gateway_provider",caller=~"$gateway_caller"}[15m])) or on() vector(0)',
          legend: "{{provider}} {{caller}}",
        },
      ],
      gridPos: { x: 12, y: 124, w: 12, h: 8 },
      unit: "short",
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Gateway Subscription Quota Utilization",
      description:
        "Current subscription quota utilization ratio (0 to 1) reported via llm-gateway CONNECT proxy snapshots, by provider, host, and quota window. LlmGatewaySubscriptionQuotaHigh fires at 90%.",
      targets: [
        {
          query:
            'max by (provider, host, window_id) (gateway_subscription_quota_used_ratio{provider=~"$gateway_provider"})',
          legend: "{{provider}} {{host}} [{{window_id}}]",
        },
      ],
      gridPos: { x: 0, y: 132, w: 12, h: 8 },
      unit: "percentunit",
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Gateway Subscription Quota Time Until Reset",
      description:
        "Seconds remaining until the active subscription quota window resets, computed from gateway_subscription_quota_reset_timestamp_seconds.",
      targets: [
        {
          query:
            'clamp_min(max by (provider, host, window_id) (gateway_subscription_quota_reset_timestamp_seconds{provider=~"$gateway_provider"}) - time(), 0)',
          legend: "{{provider}} {{host}} [{{window_id}}]",
        },
      ],
      gridPos: { x: 12, y: 132, w: 12, h: 8 },
      unit: "s",
    }),
  );

  builder.withPanel(
    createTimeseriesPanel({
      title: "Gateway Antigravity Quota Responses (15m)",
      description:
        "Antigravity quota-related HTTP responses observed by llm-gateway, grouped by RPC, status category, and parsed shape.",
      targets: [
        {
          query:
            "sum by (rpc, status, shape) (increase(gateway_antigravity_quota_responses_total[15m])) or on() vector(0)",
          legend: "{{rpc}} {{status}} ({{shape}})",
        },
      ],
      gridPos: { x: 0, y: 140, w: 24, h: 8 },
      unit: "short",
    }),
  );
}
