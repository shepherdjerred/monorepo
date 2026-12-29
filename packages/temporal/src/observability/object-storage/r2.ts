import { Gauge } from "prom-client";
import { register } from "#observability/metrics.ts";

export const cloudflareR2StorageBytes = new Gauge({
  name: "cloudflare_r2_storage_bytes",
  help: "Cloudflare R2 bucket payload and metadata storage in bytes from the latest 24-hour window",
  labelNames: ["bucket"] as const,
  registers: [register],
});

export const cloudflareR2Objects = new Gauge({
  name: "cloudflare_r2_objects",
  help: "Cloudflare R2 bucket peak object count over the latest 24-hour window",
  labelNames: ["bucket"] as const,
  registers: [register],
});

export const cloudflareR2Operations30d = new Gauge({
  name: "cloudflare_r2_operations_30d",
  help: "Trailing 30-day Cloudflare R2 requests grouped by operation class and bucket",
  labelNames: ["bucket", "class", "scope"] as const,
  registers: [register],
});

export const cloudflareR2EstimatedMonthlyCostUsd = new Gauge({
  name: "cloudflare_r2_estimated_monthly_cost_usd",
  help: "Estimated monthly Cloudflare R2 Standard cost from current storage and trailing 30-day class A and B operations",
  labelNames: ["provider"] as const,
  registers: [register],
});

export const cloudflareR2LastSuccessTimestampSeconds = new Gauge({
  name: "cloudflare_r2_last_success_timestamp_seconds",
  help: "Unix timestamp of the last successful Cloudflare R2 usage collection",
  labelNames: ["provider"] as const,
  registers: [register],
});
