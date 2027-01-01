import { expect, test } from "vitest";
import { expectPromtoolFixturePass } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/platform/promtool-fixture.ts";
import { getScoutRuleGroups } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/scout.ts";

const rule = getScoutRuleGroups()
  .flatMap((group) => group.rules ?? [])
  .find((candidate) => candidate.alert === "ScoutRiotApi429sHigh");
if (rule === undefined) throw new Error("Missing ScoutRiotApi429sHigh");

function series(environment: string, route: string, priority: string) {
  return `riot_api_429_total{environment="${environment}",route="${route}",limit_type="unknown",priority="${priority}"}`;
}

test("fires for the one host that passes 100 in an hour, all classes together", async () => {
  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        interval: "1m",
        input_series: [
          // 60 + 60 an hour on one host: over.
          { series: series("prod", "europe", "realtime"), values: "0+1x120" },
          { series: series("prod", "europe", "backfill"), values: "0+1x120" },
          // 60 an hour on each of two hosts: neither is over.
          { series: series("prod", "euw1", "realtime"), values: "0+1x120" },
          { series: series("prod", "kr", "realtime"), values: "0+1x120" },
          // Another stage is counted apart.
          { series: series("beta", "europe", "realtime"), values: "0+1x120" },
        ],
        promql_expr_test: [
          {
            expr: rule.expr.value,
            eval_time: "90m",
            exp_samples: [
              { labels: '{environment="prod", route="europe"}', value: 120 },
            ],
          },
        ],
      },
      {
        // 100 exactly is not over.
        interval: "1m",
        input_series: [
          {
            series: series("prod", "europe", "realtime"),
            values: "0+5x20 100x100",
          },
        ],
        promql_expr_test: [
          { expr: rule.expr.value, eval_time: "60m", exp_samples: [] },
        ],
      },
    ],
  });
});

test("is a warning that says which setting to put back, to what and where", () => {
  expect(rule.labels?.["severity"]).toBe("warning");
  expect(rule.for).toBe("5m");
  const description = rule.annotations?.["description"];
  expect(description).toContain("scout-finished-games-checks-per-minute");
  expect(description).toContain("set it back to 50");
  expect(description).toContain("deployment scout/");
});
