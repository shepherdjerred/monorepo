import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

export const DDNS_SYNC_STALE_EXPR = [
  'absent_over_time(temporal_ddns_last_success_timestamp_seconds{target="ddns.sjer.red"}[30m])',
  'or absent_over_time(temporal_ddns_last_success_timestamp_seconds{target="ipv4.ddns.sjer.red"}[30m])',
  "or (time() - max by (target) (max_over_time(temporal_ddns_last_success_timestamp_seconds[30m])) > 1800)",
].join(" ");

export const DDNS_UPDATE_FAILING_EXPR =
  'sum by (target) (increase(temporal_ddns_updates_total{action="failed"}[30m])) >= 3';

export const GIT_BACKUP_STALE_EXPR =
  "absent_over_time(git_backup_last_success_timestamp_seconds[28h]) or (time() - max(max_over_time(git_backup_last_success_timestamp_seconds[28h])) > 28 * 3600)";

export const GIT_BACKUP_REPO_FAILED_EXPR =
  "max by (owner, repository) (git_backup_repo_success) == 0";

export const IRIS_BACKUP_STALE_EXPR =
  "absent_over_time(iris_backup_last_success_timestamp_seconds[28h]) or (time() - max(max_over_time(iris_backup_last_success_timestamp_seconds[28h])) > 28 * 3600)";

export const MONARCH_EXPORT_AUTH_EXPIRED_EXPR =
  "max(monarch_export_auth_expired) == 1";

export const MONARCH_EXPORT_STALE_EXPR =
  "absent_over_time(monarch_export_last_success_timestamp_seconds[28h]) or (time() - max(max_over_time(monarch_export_last_success_timestamp_seconds[28h])) > 28 * 3600)";

export const STORM_REDDIT_OUTREACH_HOLD_EXPR =
  "max by (hold) (storm_reddit_outreach_account_hold) == 1";

const STORM_REDDIT_OUTREACH_PUBLISHER_STARTUP_FAILURE_EXPR =
  "max(max_over_time(storm_reddit_outreach_publisher_last_startup_failure_timestamp_seconds[30m])) > time() - 1800";

export function getTemporalOpsScheduleRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "temporal-ddns",
      rules: [
        {
          alert: "DdnsSyncStale",
          annotations: {
            summary: escapePrometheusTemplate(
              "Temporal DDNS sync for {{ $labels.target }} is stale",
            ),
            description: escapePrometheusTemplate(
              "Temporal DDNS reconciliation for {{ $labels.target }} has not recorded a successful check in over 30 minutes (six 5-minute intervals), risking stale dynamic DNS records after a public IP change. Check the ddns-sync schedule in the Temporal UI and inspect temporal-infra-worker logs.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            DDNS_SYNC_STALE_EXPR,
          ),
          for: "5m",
          labels: {
            severity: "warning",
          },
        },
        {
          alert: "DdnsUpdateFailing",
          annotations: {
            summary: escapePrometheusTemplate(
              "Temporal DDNS updates are failing for {{ $labels.target }}",
            ),
            description: escapePrometheusTemplate(
              'Temporal DDNS reconciliation for {{ $labels.target }} failed {{ $value | printf "%.0f" }} times in the last 30 minutes. Verify CLOUDFLARE_DDNS_API_TOKEN_FILE permissions, Cloudflare API reachability, and temporal-infra-worker logs.',
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            DDNS_UPDATE_FAILING_EXPR,
          ),
          for: "5m",
          labels: {
            severity: "warning",
          },
        },
      ],
    },
    {
      name: "temporal-git-backup",
      rules: [
        {
          alert: "GitBackupStale",
          annotations: {
            summary: "Daily Git repository backup is stale",
            description:
              "Temporal git-backup-daily has not completed a fully successful backup run in the last 28 hours, leaving recent repository commits and GitHub issues unarchived in SeaweedFS. Check the git-backup-daily schedule in the Temporal UI, Hub /reports, and temporal-repo-worker logs.",
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            GIT_BACKUP_STALE_EXPR,
          ),
          for: "30m",
          labels: {
            severity: "warning",
          },
        },
        {
          alert: "GitBackupRepoFailed",
          annotations: {
            summary: escapePrometheusTemplate(
              "Git backup failed for {{ $labels.owner }}/{{ $labels.repository }}",
            ),
            description: escapePrometheusTemplate(
              "The latest daily Git backup run failed for {{ $labels.owner }}/{{ $labels.repository }}, leaving recent refs or issues for that repository unbacked up in SeaweedFS git-backups. Inspect Hub /reports and temporal-repo-worker logs for mirror or GitHub API errors.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            GIT_BACKUP_REPO_FAILED_EXPR,
          ),
          for: "30m",
          labels: {
            severity: "warning",
          },
        },
      ],
    },
    {
      name: "temporal-iris-backup",
      rules: [
        {
          alert: "IrisBackupStale",
          annotations: {
            summary: "Daily Iris backup is stale",
            description:
              "Temporal iris-backup-daily has not stored a backup of the Iris home in the last 28 hours, so new chats and private skills exist only on the Iris host. Check the iris-backup-daily schedule in the Temporal UI, temporal-repo-worker logs, and that the Iris daemon on jobs is running.",
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            IRIS_BACKUP_STALE_EXPR,
          ),
          for: "30m",
          labels: {
            severity: "warning",
          },
        },
      ],
    },
    {
      name: "temporal-monarch-export",
      rules: [
        {
          alert: "MonarchExportAuthExpired",
          annotations: {
            summary: "Monarch Money daily export session expired",
            description:
              "Temporal monarch-export-daily rejected the stored Monarch Money browser session cookies. Run `bun run --cwd packages/monarch login:sync` on a workstation to update the temporal-monarch-session 1Password item (temporal-monarch-worker auto-restarts).",
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            MONARCH_EXPORT_AUTH_EXPIRED_EXPR,
          ),
          for: "5m",
          labels: {
            severity: "warning",
          },
        },
        {
          alert: "MonarchExportStale",
          annotations: {
            summary: "Daily Monarch Money data export is stale",
            description:
              "Temporal monarch-export-daily has not completed a successful export to SeaweedFS monarch-exports in the last 28 hours. Check the monarch-export-daily schedule in the Temporal UI, Hub /reports, and temporal-monarch-worker logs.",
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            MONARCH_EXPORT_STALE_EXPR,
          ),
          for: "30m",
          labels: {
            severity: "warning",
          },
        },
      ],
    },
    {
      name: "storm-promotion",
      rules: [
        {
          alert: "StormRedditOutreachPublisherStartupFailed",
          annotations: {
            summary: "The Storm Reddit outreach publisher failed to start",
            description:
              "A prepared comment could not enter the publisher in the last 30 minutes. The sweep can still complete. Check the failed comment in Hub /promotion and the storm-promotion activity history for the startup error.",
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            STORM_REDDIT_OUTREACH_PUBLISHER_STARTUP_FAILURE_EXPR,
          ),
          labels: {
            severity: "warning",
          },
        },
        {
          alert: "StormRedditOutreachAccountHold",
          annotations: {
            summary: escapePrometheusTemplate(
              "The Storm Reddit promotion account is held ({{ $labels.hold }})",
            ),
            description: escapePrometheusTemplate(
              "The shared u/the_storm_mc Reddit promotion account has been held on {{ $labels.hold }} for over 30 minutes, pausing 5-minute outreach sweeps and standalone Reddit posts. Check Hub /promotion for the triggering source, signal, and URL, restore the signed-in browser session if needed, and run restoreStormRedditAccount on monorepo-workflows in prod.",
            ),
          },
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            STORM_REDDIT_OUTREACH_HOLD_EXPR,
          ),
          for: "30m",
          labels: {
            severity: "warning",
          },
        },
      ],
    },
  ];
}
