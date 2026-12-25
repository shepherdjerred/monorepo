import {
  BUILTIN_DASHBOARD_MAP,
  type DashboardInput,
  type DashboardOutput,
  type DashboardTile,
} from "#shared/dashboards.ts";
import { buildConsoleLatencyTiles } from "./dashboard-console-latency.ts";
import {
  buildScoutFeaturesTiles,
  buildScoutGrowthTiles,
} from "./dashboard-scout.ts";
import {
  buildStormProductTiles,
  buildStreambotUsageTiles,
} from "./dashboard-storm-streambot.ts";
import {
  buildPaidAcquisitionTiles,
  buildWebsiteMetricsTiles,
} from "./dashboard-web-scout.ts";
import type { AnalyticsRepository } from "./repository.ts";

export async function buildBuiltinDashboard(
  repo: AnalyticsRepository,
  input: DashboardInput,
  now = new Date(),
): Promise<DashboardOutput> {
  const meta = BUILTIN_DASHBOARD_MAP[input.id];
  const windowDays = input.days ?? meta.defaultDays;

  let tiles: DashboardTile[];
  switch (input.id) {
    case "website-metrics":
      tiles = await buildWebsiteMetricsTiles({
        repo,
        days: windowDays,
        siteKey: input.siteKey,
        stage: input.stage,
        now,
      });
      break;
    case "paid-acquisition":
      tiles = await buildPaidAcquisitionTiles(
        repo,
        windowDays,
        input.stage,
        now,
      );
      break;
    case "scout-growth":
      tiles = await buildScoutGrowthTiles(repo, windowDays, input.stage, now);
      break;
    case "scout-features":
      tiles = await buildScoutFeaturesTiles(repo, windowDays, input.stage, now);
      break;
    case "storm-product":
      tiles = await buildStormProductTiles(repo, windowDays, input.stage, now);
      break;
    case "streambot-usage":
      tiles = await buildStreambotUsageTiles(
        repo,
        windowDays,
        input.stage,
        now,
      );
      break;
    case "console-latency":
      tiles = await buildConsoleLatencyTiles(repo, windowDays, now);
      break;
  }

  return {
    id: meta.id,
    name: meta.name,
    description: meta.description,
    windowDays,
    generatedAt: now.toISOString(),
    tiles,
  };
}
