import { DashboardBuilder } from "@grafana/grafana-foundation-sdk/dashboard";
import { exportDashboardWithHelmEscaping } from "./dashboard-export.ts";
import { createTimeseriesPanel } from "./shared/dashboard-panels.ts";

export function exportExternalAccountsDashboardJson(): string {
  const dashboard = new DashboardBuilder("External Accounts and Storage")
    .uid("external-accounts")
    .tags(["external-accounts", "billing", "storage"])
    .time({ from: "now-14d", to: "now" });

  const panels = [
    {
      title: "Time since last successful collection",
      unit: "s",
      targets: [
        {
          query: "time() - r2:usage_last_success_timestamp_seconds",
          legend: "Cloudflare R2",
        },
        {
          query: "time() - pinterest_ads_last_success_timestamp_seconds",
          legend: "Pinterest Ads",
        },
        {
          query: "time() - external_account:last_success_timestamp_seconds",
          legend: "{{provider}}",
        },
      ],
    },
    {
      title: "Object storage estimated monthly cost",
      unit: "currencyUSD",
      targets: [
        {
          query: "object_storage:estimated_monthly_cost_usd",
          legend: "Combined",
        },
        { query: "b2:estimated_monthly_cost_usd", legend: "Backblaze B2" },
        { query: "r2:estimated_monthly_cost_usd", legend: "Cloudflare R2" },
      ],
    },
    {
      title: "Backblaze retained bytes by backup source",
      unit: "bytes",
      targets: [
        {
          query: "sum by (source, version) (b2:source_bytes) > 0",
          legend: "{{source}} {{version}}",
        },
      ],
    },
    {
      title: "Retained uploads in the 24 hours before each scan",
      unit: "bytes",
      targets: [
        {
          query: "sum by (source) (b2:source_new_bytes) > 0",
          legend: "{{source}}",
        },
      ],
    },
    {
      title: "Backblaze storage by bucket and version",
      unit: "bytes",
      targets: [
        { query: "b2:storage_bytes", legend: "{{bucket}} {{version}}" },
      ],
    },
    {
      title: "Backblaze monthly storage cost by bucket",
      unit: "currencyUSD",
      targets: [
        { query: "b2:bucket_estimated_monthly_cost_usd", legend: "{{bucket}}" },
      ],
    },
    {
      title: "Backblaze file versions by bucket",
      targets: [
        { query: "b2:file_versions", legend: "{{bucket}} {{version}}" },
      ],
    },
    {
      title: "R2 storage by bucket",
      unit: "bytes",
      targets: [{ query: "r2:storage_bytes", legend: "{{bucket}}" }],
    },
    {
      title: "R2 objects by bucket",
      targets: [{ query: "r2:objects", legend: "{{bucket}}" }],
    },
    {
      title: "R2 operations over 30 days",
      targets: [
        {
          query: 'r2:operations_30d{scope="bucket"}',
          legend: "{{bucket}} {{class}}",
        },
        {
          query: 'r2:operations_30d{scope="account"}',
          legend: "Account {{class}}",
        },
      ],
    },
    {
      title: "Pinterest spend over 30 days",
      unit: "currencyUSD",
      targets: [{ query: "pinterest_ads_spend_usd_30d", legend: "Spend" }],
    },
    {
      title: "Pinterest performance over 30 days",
      targets: [
        { query: "pinterest_ads_impressions_30d", legend: "Impressions" },
        { query: "pinterest_ads_clicks_30d", legend: "Clicks" },
      ],
    },
    {
      title: "Anti-Captcha prepaid balance",
      unit: "currencyUSD",
      targets: [
        {
          query: "external_account:anticaptcha_balance_usd",
          legend: "Balance",
        },
      ],
    },
    {
      title: "Promotion CAPTCHA allowance this month",
      unit: "currencyUSD",
      targets: [
        {
          query: "external_account:promotion_solver_reserved_usd",
          legend: "Reserved and charged",
        },
        {
          query: "external_account:promotion_solver_allowance_usd",
          legend: "Allowance",
        },
      ],
    },
    {
      title: "Time until AirVPN subscription expiry",
      unit: "s",
      targets: [
        {
          query:
            "external_account:airvpn_subscription_expiry_timestamp_seconds - time()",
          legend: "Time remaining",
        },
      ],
    },
  ];

  for (const [index, panel] of panels.entries()) {
    dashboard.withPanel(
      createTimeseriesPanel({
        ...panel,
        gridPos: {
          x: (index % 2) * 12,
          y: Math.floor(index / 2) * 7,
          w: 12,
          h: 7,
        },
      }),
    );
  }
  return exportDashboardWithHelmEscaping(dashboard.build());
}
