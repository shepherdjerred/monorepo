import { test } from "vitest";
import {
  alertExpression,
  expectPromqlAt5m,
  expectPromqlAtHour,
  podGauge,
} from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/rules/platform/promtool-fixture.ts";
import { getBackblazeCostRuleGroups } from "./backblaze-cost.ts";

const rules = getBackblazeCostRuleGroups().flatMap(
  (group) => group.rules ?? [],
);

test("includes hidden bytes in the B2 ceiling and escalates at exactly $30", async () => {
  await expectPromqlAt5m(
    [
      {
        series: 'b2:storage_bytes{version="current"}',
        values: "3200000000000+0x5",
      },
      {
        series: 'b2:storage_bytes{version="historical"}',
        values: "300000000000+0x5",
      },
      { series: "object_storage:estimated_monthly_cost_usd", values: "30+0x5" },
    ],
    {
      [alertExpression(rules, "BackblazeStorageOverBudget")]: [
        { labels: "{}", value: 3.5e12 },
      ],
      [alertExpression(rules, "ObjectStorageOverTarget")]: [],
      [alertExpression(rules, "ObjectStorageOverBudget")]: [
        {
          labels: '{__name__="object_storage:estimated_monthly_cost_usd"}',
          value: 30,
        },
      ],
    },
  );
});

test("keeps source labels and removes previous workers from upload volume", async () => {
  const old = 'instance="old",job="infra",bucket="seaweedfs-backups"';
  const latest = 'instance="new",job="infra",bucket="seaweedfs-backups"';
  await expectPromqlAtHour(
    recordingExpression("b2:source_new_bytes"),
    14,
    [
      podGauge(
        `backblaze_inventory_last_success_timestamp_seconds{${old}}`,
        0,
        0,
        2,
      ),
      podGauge(`backblaze_source_new_bytes{${old},source="sites"}`, 400, 0, 2),
      podGauge(
        `backblaze_inventory_last_success_timestamp_seconds{${latest}}`,
        21_600,
        6,
        2,
      ),
      podGauge(`backblaze_source_new_bytes{${latest},source="sites"}`, 0, 6, 2),
      podGauge(`backblaze_source_new_bytes{${latest},source="git"}`, 15, 6, 2),
    ],
    [
      { labels: '{bucket="seaweedfs-backups",source="sites"}', value: 0 },
      { labels: '{bucket="seaweedfs-backups",source="git"}', value: 15 },
    ],
  );
});

function recordingExpression(record: string): string {
  const expression = rules.find((rule) => rule.record === record)?.expr.value;
  if (typeof expression !== "string") {
    throw new TypeError(`Missing ${record} rule`);
  }
  return expression;
}

test("uses the latest scan per bucket and rejects stale small-bucket gauges", async () => {
  const old = 'instance="old",job="infra",bucket="seaweedfs-backups"';
  const latest = 'instance="new",job="infra",bucket="seaweedfs-backups"';
  const small = 'instance="old",job="infra",bucket="sjerred-postgres-wal"';
  await expectPromqlAtHour(
    recordingExpression("b2:storage_bytes"),
    14,
    [
      podGauge(
        `backblaze_inventory_last_success_timestamp_seconds{${old}}`,
        0,
        0,
        2,
      ),
      podGauge(`backblaze_storage_bytes{${old},version="current"}`, 100, 0, 2),
      podGauge(
        `backblaze_inventory_last_success_timestamp_seconds{${latest}}`,
        21_600,
        6,
        2,
      ),
      podGauge(
        `backblaze_storage_bytes{${latest},version="current"}`,
        80,
        6,
        2,
      ),
      podGauge(
        `backblaze_inventory_last_success_timestamp_seconds{${small}}`,
        0,
        0,
        2,
      ),
      podGauge(`backblaze_storage_bytes{${small},version="current"}`, 0, 0, 2),
    ],
    [{ labels: '{bucket="seaweedfs-backups",version="current"}', value: 80 }],
  );
});

test("alerts when the inventory is incomplete and omits the combined estimate", async () => {
  await expectPromqlAt5m(
    [
      {
        series: 'b2:bucket_estimated_monthly_cost_usd{bucket="sjerred-velero"}',
        values: "28+0x5",
      },
      {
        series: 'r2:estimated_monthly_cost_usd{provider="cloudflare_r2"}',
        values: "5+0x5",
      },
    ],
    {
      [alertExpression(rules, "BackblazeInventoryStale")]: [
        { labels: "{}", value: 1 },
      ],
      [recordingExpression("b2:estimated_monthly_cost_usd")]: [],
    },
  );
});

test("adds the B2 and R2 estimates and escalates at $30", async () => {
  await expectPromqlAt5m(
    [
      { series: "b2:estimated_monthly_cost_usd", values: "28+0x5" },
      {
        series: 'r2:estimated_monthly_cost_usd{provider="cloudflare_r2"}',
        values: "5+0x5",
      },
      {
        series: "object_storage:estimated_monthly_cost_usd",
        values: "33+0x5",
      },
    ],
    {
      [recordingExpression("object_storage:estimated_monthly_cost_usd")]: [
        { labels: "{}", value: 33 },
      ],
      [alertExpression(rules, "ObjectStorageOverTarget")]: [],
      [alertExpression(rules, "ObjectStorageOverBudget")]: [
        {
          labels: '{__name__="object_storage:estimated_monthly_cost_usd"}',
          value: 33,
        },
      ],
    },
  );
});
