import { describe, expect, test } from "vitest";
import { getScoutRuleGroups } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/scout.ts";

describe("Scout report lake alert rules", () => {
  test("a missing lake alerts from the gauge the backend sets to 0", () => {
    const group = getScoutRuleGroups().find(
      (candidate) => candidate.name === "scout-report-lake",
    );
    const rule = group?.rules?.find(
      (candidate) => candidate.alert === "ScoutReportLakeNotPublished",
    );
    expect(rule?.expr.value).toBe(
      "min by (environment) (report_lake_published) < 1",
    );
    expect(rule?.labels?.["severity"]).toBe("critical");
  });
});
