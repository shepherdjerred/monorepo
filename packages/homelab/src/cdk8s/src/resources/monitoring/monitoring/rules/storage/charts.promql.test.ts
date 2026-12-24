import { expect, test } from "vitest";
import { getChartsRuleGroups } from "./charts.ts";
import {
  alertExpression,
  evaluatePromqlAt5m,
  expectPromqlAtHour,
} from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/platform/promtool-fixture.ts";

const QUOTA = 8_053_063_680;
const rules = getChartsRuleGroups().flatMap((group) => group.rules ?? []);
const high = alertExpression(rules, "ChartsStorageQuotaHigh");
const critical = alertExpression(rules, "ChartsStorageQuotaCritical");
const unreadable = alertExpression(rules, "ChartsQuotaFlagUnreadable");
const unchecked = alertExpression(rules, "ChartsOverQuotaUploadUnchecked");

/** The two gauges each named pod exports. */
function scrapes(stored: number, pods: readonly string[] = ["a"]) {
  return pods.flatMap((pod) => [
    {
      series: `charts_storage_bytes{job="charts",pod="${pod}"}`,
      values: `${String(stored)}+0x10`,
    },
    {
      series: `charts_quota_bytes{job="charts",pod="${pod}"}`,
      values: `${String(QUOTA)}+0x10`,
    },
  ]);
}

/** One pod's flag reads, sampled every 5 minutes for an hour. */
function flagReads(pod: string, readable: string, lastRead: string) {
  return [
    {
      series: `charts_quota_flag_readable{job="charts",pod="${pod}"}`,
      values: readable,
    },
    {
      series: `charts_quota_flag_last_read_timestamp_seconds{job="charts",pod="${pod}"}`,
      values: lastRead,
    },
  ];
}

/** Over-quota uploads with one decision, one value a minute. */
function uploads(decision: string, values: string) {
  return [
    {
      series: `charts_over_quota_uploads_total{job="charts",decision="${decision}"}`,
      values,
    },
  ];
}

test("ships each alert with its hold and severity", () => {
  expect(
    rules.map((rule) => [rule.alert, rule.for, rule.labels?.["severity"]]),
  ).toEqual([
    ["ChartsStorageQuotaHigh", "15m", "warning"],
    ["ChartsStorageQuotaCritical", "5m", "critical"],
    ["ChartsQuotaFlagUnreadable", "30m", "warning"],
    ["ChartsOverQuotaUploadUnchecked", "0m", "warning"],
  ]);
});

test("stays quiet at the usage measured on 2026-12-24 and at each threshold", async () => {
  await evaluatePromqlAt5m(scrapes(1_194_262_118), {
    [high]: [],
    [critical]: [],
  });
  await evaluatePromqlAt5m(scrapes(QUOTA * 0.75), { [high]: [] });
  await evaluatePromqlAt5m(scrapes(QUOTA * 0.9), { [critical]: [] });
});

test("fires once per threshold, including while a rollout runs two pods", async () => {
  await evaluatePromqlAt5m(scrapes(QUOTA * 0.8), {
    [high]: [{ labels: "{}", value: 0.8 }],
    [critical]: [],
  });
  await evaluatePromqlAt5m(scrapes(QUOTA, ["old", "new"]), {
    [high]: [{ labels: "{}", value: 1 }],
    [critical]: [{ labels: "{}", value: 1 }],
  });
});

test("reports a flag that either pod of a rollout cannot read", async () => {
  const fresh = "0+300x12";
  const healthy = flagReads("old", "1+0x12", fresh);
  await expectPromqlAtHour(unreadable, 1, healthy, []);
  await expectPromqlAtHour(
    unreadable,
    1,
    [...healthy, ...flagReads("new", "0+0x12", fresh)],
    [{ labels: "{}", value: 0 }],
  );
  // A read that recovers resets the alert's hold.
  await expectPromqlAtHour(
    unreadable,
    1,
    flagReads("old", "1 1 0 0 0 0 0 0 0 0 0 1 1", fresh),
    [],
  );
});

test("reports a flag reader that stopped, or its missing metric", async () => {
  await expectPromqlAtHour(
    unreadable,
    1,
    flagReads("a", "1+0x12", "3000+0x12"),
    [{ labels: "{}", value: 600 }],
  );
  await expectPromqlAtHour(
    unreadable,
    1,
    flagReads("a", "1+0x12", "3000+0x12").slice(0, 1),
    [{ labels: "{}", value: 1 }],
  );
});

test("reports an upload stored without its flag, and no other decision", async () => {
  await evaluatePromqlAt5m(
    uploads("accepted_flag_unavailable", "0 0 0 1 1 1"),
    {
      [unchecked]: [{ labels: "{}", value: 1 }],
    },
  );
  await evaluatePromqlAt5m(uploads("accepted_flag_unavailable", "1+0x5"), {
    [unchecked]: [],
  });
  for (const decision of ["rejected", "accepted_enforcement_off"]) {
    await evaluatePromqlAt5m(uploads(decision, "0 0 0 1 1 1"), {
      [unchecked]: [],
    });
  }
});
