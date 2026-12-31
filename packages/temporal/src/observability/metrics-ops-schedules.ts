import { Counter, Gauge, Histogram } from "prom-client";
import { register } from "./metrics.ts";

// ---------------------------------------------------------------------------
// ddns-sync workflow metrics (temporal-infra-worker)
// ---------------------------------------------------------------------------

export const temporalDdnsLastSuccessTimestampSeconds = new Gauge({
  name: "temporal_ddns_last_success_timestamp_seconds",
  help: "Unix timestamp of the last successful DDNS reconciliation for a hostname target",
  labelNames: ["target"] as const,
  registers: [register],
});

export const temporalDdnsUpdatesTotal = new Counter({
  name: "temporal_ddns_updates_total",
  help: "DDNS target reconciliation outcomes by target, action (unchanged | updated | failed), and outcome",
  labelNames: ["target", "action", "outcome"] as const,
  registers: [register],
});

// ---------------------------------------------------------------------------
// git-backup-daily workflow metrics (temporal-repo-worker)
// ---------------------------------------------------------------------------

export const gitBackupLastSuccessTimestampSeconds = new Gauge({
  name: "git_backup_last_success_timestamp_seconds",
  help: "Unix timestamp of the last fully successful daily Git backup run",
  registers: [register],
});

export const gitBackupReposDiscovered = new Gauge({
  name: "git_backup_repos_discovered",
  help: "Number of GitHub repositories discovered in the latest Git backup run",
  registers: [register],
});

export const gitBackupRepoSuccess = new Gauge({
  name: "git_backup_repo_success",
  help: "Whether the latest Git backup succeeded (1) or failed (0) for each discovered repository",
  labelNames: ["owner", "repository"] as const,
  registers: [register],
});

export const gitBackupDurationSeconds = new Histogram({
  name: "git_backup_duration_seconds",
  help: "Wall-clock duration of daily Git backup runs in seconds",
  buckets: [10, 30, 60, 180, 300, 600, 1200, 1800, 3600, 7200],
  registers: [register],
});

// ---------------------------------------------------------------------------
// etcd-snapshot workflow metrics (temporal-etcd-backup-worker)
// ---------------------------------------------------------------------------

export const etcdSnapshotLastSuccessTimestampSeconds = new Gauge({
  name: "etcd_snapshot_last_success_timestamp_seconds",
  help: "Unix capture time of the newest etcd snapshot stored offsite",
  registers: [register],
});

export const etcdSnapshotStoredBytes = new Gauge({
  name: "etcd_snapshot_stored_bytes",
  help: "Encrypted size of the newest etcd snapshot stored offsite",
  registers: [register],
});

// ---------------------------------------------------------------------------
// iris-backup-daily workflow metrics (temporal-repo-worker)
// ---------------------------------------------------------------------------

export const irisBackupLastSuccessTimestampSeconds = new Gauge({
  name: "iris_backup_last_success_timestamp_seconds",
  help: "Unix start time of the newest stored backup of the Iris home",
  registers: [register],
});

export const irisBackupStoredBytes = new Gauge({
  name: "iris_backup_stored_bytes",
  help: "Encrypted size of the newest stored backup of the Iris home",
  registers: [register],
});

// ---------------------------------------------------------------------------
// monarch-export-daily workflow metrics (temporal-finance-worker)
// ---------------------------------------------------------------------------

export const monarchExportLastSuccessTimestampSeconds = new Gauge({
  name: "monarch_export_last_success_timestamp_seconds",
  help: "Unix timestamp of the last successful daily Monarch Money data export",
  registers: [register],
});

export const monarchExportAuthExpired = new Gauge({
  name: "monarch_export_auth_expired",
  help: "Whether the stored Monarch Money browser session is expired (1) or healthy (0)",
  registers: [register],
});

export const monarchExportSessionExpiresTimestampSeconds = new Gauge({
  name: "monarch_export_session_expires_timestamp_seconds",
  help: "Unix timestamp when the stored Monarch Money session_id cookie expires",
  registers: [register],
});

export const monarchExportAccountsTotal = new Gauge({
  name: "monarch_export_accounts_total",
  help: "Number of Monarch Money accounts included in the latest export",
  registers: [register],
});

export const monarchExportTransactionsTotal = new Gauge({
  name: "monarch_export_transactions_total",
  help: "Number of Monarch Money transactions included in the latest export",
  registers: [register],
});

export const monarchExportBalanceRowsTotal = new Gauge({
  name: "monarch_export_balance_rows_total",
  help: "Number of daily account balance rows included in the latest export",
  registers: [register],
});

export const monarchExportDurationSeconds = new Histogram({
  name: "monarch_export_duration_seconds",
  help: "Wall-clock duration of daily Monarch Money data export runs in seconds",
  buckets: [1, 5, 10, 30, 60, 120, 300, 600],
  registers: [register],
});
