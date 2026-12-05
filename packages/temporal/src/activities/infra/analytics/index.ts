import { runAnalyticsMaintenance } from "./analytics-maintenance.ts";
import { syncAnalyticsPinterest } from "./analytics-pinterest-sync.ts";

export const analyticsActivities = {
  syncAnalyticsPinterest,
  runAnalyticsMaintenance,
};

export type AnalyticsActivities = typeof analyticsActivities;
