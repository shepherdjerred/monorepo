import {
  type PrometheusRuleSpecGroups,
  PrometheusRuleSpecGroupsRulesExpr,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/rules/shared.ts";

const expr = (query: string) =>
  PrometheusRuleSpecGroupsRulesExpr.fromString(query);

const large = 'bucket=~"seaweedfs-backups|sjerred-velero"';
const small = 'bucket=~"sjerred-etcd-snapshots|sjerred-postgres-wal"';
const inventoryTimestamp = "backblaze_inventory_last_success_timestamp_seconds";

function freshObservation(selector: string, window: string, seconds: number) {
  const observed = `last_over_time(${inventoryTimestamp}{${selector}}[${window}])`;
  return `(${observed} == on (bucket) group_left max by (bucket) (${observed})) and (time() - ${observed} <= ${String(seconds)})`;
}

function fromLatestInventory(metric: string, labels = "bucket, version") {
  return `max by (${labels}) (
    (last_over_time(${metric}{${large}}[36h]) and on (bucket, job, instance) (${freshObservation(large, "36h", 129_600)}))
    or
    (last_over_time(${metric}{${small}}[12h]) and on (bucket, job, instance) (${freshObservation(small, "12h", 43_200)}))
  )`;
}

const combined = "object_storage:estimated_monthly_cost_usd";

export function getBackblazeCostRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "object-storage-cost.rules",
      rules: [
        {
          record: "b2:storage_bytes",
          expr: expr(fromLatestInventory("backblaze_storage_bytes")),
        },
        {
          record: "b2:source_bytes",
          expr: expr(
            fromLatestInventory(
              "backblaze_source_bytes",
              "bucket, source, version",
            ),
          ),
        },
        {
          record: "b2:source_new_bytes",
          expr: expr(
            fromLatestInventory("backblaze_source_new_bytes", "bucket, source"),
          ),
        },
        {
          record: "b2:file_versions",
          expr: expr(fromLatestInventory("backblaze_file_versions")),
        },
        {
          record: "b2:bucket_estimated_monthly_cost_usd",
          expr: expr("sum by (bucket) (b2:storage_bytes) / 1e12 * 6.95"),
        },
        {
          record: "b2:estimated_monthly_cost_usd",
          expr: expr(
            "sum(b2:bucket_estimated_monthly_cost_usd) and (count(b2:bucket_estimated_monthly_cost_usd) == 4)",
          ),
        },
        {
          record: combined,
          expr: expr(
            "b2:estimated_monthly_cost_usd + sum(r2:estimated_monthly_cost_usd)",
          ),
        },
        {
          alert: "BackblazeInventoryStale",
          expr: expr(
            "(count(b2:bucket_estimated_monthly_cost_usd) < 4) or absent(b2:bucket_estimated_monthly_cost_usd)",
          ),
          for: "1h",
          labels: { severity: "warning", category: "billing" },
          annotations: {
            summary: "Backblaze bucket inventory is incomplete or stale",
            description:
              "The combined cost estimate requires recent scans of all four backup buckets. Check the Backblaze Temporal Schedules.",
          },
        },
        {
          alert: "BackblazeStorageOverBudget",
          expr: expr("sum(b2:storage_bytes) > 3.4e12"),
          for: "30m",
          labels: { severity: "warning", category: "billing" },
          annotations: {
            summary: "B2 exceeds the 3.4 TB backup budget",
            description:
              "Check historical versions, new uploads by source and ZFS rotation in External Accounts and Storage. Verify recovery before reclaiming anything.",
          },
        },
        {
          alert: "ObjectStorageOverTarget",
          expr: expr(`${combined} > 20 and ${combined} < 30`),
          for: "30m",
          labels: { severity: "warning", category: "billing" },
          annotations: {
            summary: "Estimated object storage cost is above $20 per month",
            description:
              "Review cost and retained versions by bucket in Grafana.",
          },
        },
        {
          alert: "ObjectStorageOverBudget",
          expr: expr(`${combined} >= 30`),
          for: "30m",
          labels: { severity: "critical", category: "billing" },
          annotations: {
            summary: "Estimated object storage cost reached $30 per month",
            description:
              "Review cost and retained versions by bucket in Grafana.",
          },
        },
        {
          alert: "ObjectStorageCostGrowing",
          expr: expr(`${combined} - (${combined} offset 7d) > 2`),
          for: "30m",
          labels: { severity: "warning", category: "billing" },
          annotations: {
            summary:
              "Object storage monthly cost rose by more than $2 in seven days",
            description:
              "Compare bucket sizes and historical versions with last week.",
          },
        },
        {
          alert: "BackblazeBucketStorageDropped",
          expr: expr(
            "sum by (bucket) (b2:storage_bytes offset 1d) - sum by (bucket) (b2:storage_bytes) > 100e9 and sum by (bucket) (b2:storage_bytes) < 0.8 * sum by (bucket) (b2:storage_bytes offset 1d)",
          ),
          for: "30m",
          labels: { severity: "warning", category: "storage" },
          annotations: {
            summary: escapePrometheusTemplate(
              "Backblaze bucket {{ $labels.bucket }} lost substantial stored data",
            ),
            description:
              "Stored bytes fell by over 100 GB and 20% in one day. Confirm backup coverage and check lifecycle or deletion activity.",
          },
        },
      ],
    },
  ];
}
