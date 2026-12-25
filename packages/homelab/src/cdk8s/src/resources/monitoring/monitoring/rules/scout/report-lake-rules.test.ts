import { describe, expect, test } from "vitest";
import {
  alertExpression,
  evaluatePromqlAt5m,
} from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/platform/promtool-fixture.ts";
import { getScoutRuleGroups } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/scout.ts";

const rules = getScoutRuleGroups()
  .filter((group) => group.name === "scout-report-lake")
  .flatMap((group) => group.rules ?? []);

function published(role: string, value: number) {
  return {
    series: `report_lake_published{environment="prod",role="${role}"}`,
    values: `${value.toString()}x5`,
  };
}

describe("ScoutReportLakeNotPublished", () => {
  const expression = alertExpression(rules, "ScoutReportLakeNotPublished");

  test("is critical", () => {
    expect(rules.map((rule) => rule.labels)).toEqual([
      { severity: "critical" },
    ]);
  });

  test("ignores the 0 every other role exports", async () => {
    await evaluatePromqlAt5m(
      [
        published("application", 1),
        published("gateway", 0),
        published("activity-worker", 0),
      ],
      { [expression]: [] },
    );
  });

  test("fires on the application's 0", async () => {
    await evaluatePromqlAt5m(
      [published("application", 0), published("gateway", 0)],
      { [expression]: [{ labels: '{environment="prod"}', value: 0 }] },
    );
  });
});
