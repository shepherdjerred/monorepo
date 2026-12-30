/**
 * Headline metric ids. The collector emits them and renderers (web tiles,
 * digest, CLI) read them, so both sides share these constants.
 */
export const METRIC_IDS = {
  alertsFiring: "alerts.firing",
  alertsCritical: "alerts.critical",
  alertsWarning: "alerts.warning",
  houseChoresOpen: "house.chores.open",

  nodesReady: "nodes.ready",
  nodesTotal: "nodes.total",
  podsUnhealthy: "pods.unhealthy",
  argoAppsUnhealthy: "argo.apps.unhealthy",
  argoAppsOutOfSync: "argo.apps.out_of_sync",
  cpuUsedRatio: "cluster.cpu.used_ratio",
  memoryUsedRatio: "cluster.memory.used_ratio",

  prsOpen: "github.prs.open",
  prsAwaitingMe: "github.prs.awaiting_me",
  prsMerged7d: "github.prs.merged_7d",
  prMedianHoursToMerge30d: "github.prs.median_hours_to_merge_30d",
  renovatePending: "renovate.pending",
  renovateAwaitingApproval: "renovate.awaiting_approval",

  trackerOpen: "tracker.issues.open",
  trackerTriage: "tracker.issues.triage",
  experimentsRunning: "experiments.running",
  experimentsDue: "experiments.due",
  experimentsMissingEvidence: "experiments.missing_evidence",

  bugsinkUnresolved: "bugsink.issues.unresolved",

  probesDown: "probes.down",
  pageviews24h: "analytics.pageviews_24h",

  aiCostMonthToDateUsd: "ai.cost.month_to_date_usd",
  aiCostProjectedUsd: "ai.cost.projected_month_usd",
  aiCodexApiKeyEstimateUsd: "ai.cost.codex_api_key_catalog_month_to_date_usd",
  aiTokens24h: "ai.tokens_24h",
  aiQuotaMaxUsedRatio: "ai.quota.max_used_ratio",

  diskMaxUsedRatio: "maintenance.disk.max_used_ratio",
  certificatesExpiringSoon: "maintenance.certificates.expiring_soon",
  backupsStale: "maintenance.backups.stale",
  backupsFailed: "maintenance.backups.failed",
  schedulesFailed: "temporal.schedules.failed",
  schedulesUnknown: "temporal.schedules.unknown",
  schedulesPaused: "temporal.schedules.paused",

  logErrors1h: "logs.errors_1h",
  traceErrors1h: "traces.errors_1h",
  slowTraces1h: "traces.slow_1h",
} as const;

export type MetricId = (typeof METRIC_IDS)[keyof typeof METRIC_IDS];
