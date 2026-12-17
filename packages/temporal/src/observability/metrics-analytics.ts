import { Counter, Gauge } from "prom-client";
import { register } from "./metrics.ts";

// ---------------------------------------------------------------------------
// Analytics sync & maintenance workflow metrics (temporal-infra-worker)
// ---------------------------------------------------------------------------

export const temporalAnalyticsRunsTotal = new Counter({
  name: "temporal_analytics_runs_total",
  help: "Analytics scheduled activity runs by job (pinterest-sync | maintenance | storm-discord-invites-sync | discord-archive-stats-sync) and outcome (succeeded | skipped | failed)",
  labelNames: ["job", "outcome"] as const,
  registers: [register],
});

export const temporalAnalyticsLastSuccessTimestampSeconds = new Gauge({
  name: "temporal_analytics_last_success_timestamp_seconds",
  help: "Unix timestamp of the last successful Analytics scheduled activity run, by job",
  labelNames: ["job"] as const,
  registers: [register],
});

export const temporalAnalyticsLastOutcomeTimestampSeconds = new Gauge({
  name: "temporal_analytics_last_outcome_timestamp_seconds",
  help: "Unix timestamp of the last Analytics scheduled activity run, by job and outcome",
  labelNames: ["job", "outcome"] as const,
  registers: [register],
});

export const temporalAnalyticsPinterestEntitiesSynced = new Gauge({
  name: "temporal_analytics_pinterest_entities_synced",
  help: "Number of Pinterest Ads entities upserted by the latest successful sync",
  registers: [register],
});

export const temporalAnalyticsPinterestMetricsSynced = new Gauge({
  name: "temporal_analytics_pinterest_metrics_synced",
  help: "Number of Pinterest Ads daily metric rows upserted by the latest successful sync",
  registers: [register],
});

export const temporalStormDiscordInviteUses = new Gauge({
  name: "temporal_storm_discord_invite_uses",
  help: "Cumulative Discord invite uses observed for The Storm by surface, category, and invite code",
  labelNames: ["surface", "category", "code"] as const,
  registers: [register],
});

export type AnalyticsJobName =
  | "pinterest-sync"
  | "maintenance"
  | "storm-discord-invites-sync"
  | "discord-archive-stats-sync";
export type AnalyticsJobOutcome = "succeeded" | "skipped" | "failed";

export function recordAnalyticsJobOutcome(
  job: AnalyticsJobName,
  outcome: AnalyticsJobOutcome,
  timestampSeconds: number,
): void {
  temporalAnalyticsRunsTotal.inc({ job, outcome });
  temporalAnalyticsLastOutcomeTimestampSeconds.set(
    { job, outcome },
    timestampSeconds,
  );
  if (outcome === "succeeded") {
    temporalAnalyticsLastSuccessTimestampSeconds.set({ job }, timestampSeconds);
  }
}
