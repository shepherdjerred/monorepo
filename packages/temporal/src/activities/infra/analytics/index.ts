import { runAnalyticsMaintenance } from "./analytics-maintenance.ts";
import { syncAnalyticsPinterest } from "./analytics-pinterest-sync.ts";
import { syncStormDiscordInvites } from "./analytics-storm-discord-invites-sync.ts";

export const analyticsActivities = {
  syncAnalyticsPinterest,
  runAnalyticsMaintenance,
  syncStormDiscordInvites,
};

export type AnalyticsActivities = typeof analyticsActivities;
