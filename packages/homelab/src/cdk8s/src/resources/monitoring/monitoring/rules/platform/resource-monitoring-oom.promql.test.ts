import { test } from "vitest";
import { PROD_NODE_HOSTNAME } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import {
  alertExpression,
  expectPromtoolFixturePass,
} from "./promtool-fixture.ts";
import { getProductionResourceMonitoringRuleGroups } from "./resource-monitoring-production.ts";

test("ProductionNodeOomKillsHigh fires on a bad day, not on a few kills", async () => {
  const expr = alertExpression(
    getProductionResourceMonitoringRuleGroups().flatMap(
      (group) => group.rules ?? [],
    ),
    "ProductionNodeOomKillsHigh",
  );
  const node = `node="${PROD_NODE_HOSTNAME}"`;
  await expectPromtoolFixturePass({
    evaluation_interval: "1h",
    // Kills per day: the quiet and bad ends of the week to 2026-12-25.
    tests: [
      { kills: 2, fires: false },
      { kills: 48, fires: true },
    ].map(({ kills, fires }) => ({
      interval: "1h",
      input_series: [
        {
          series: `node_vmstat_oom_kill{${node}}`,
          values: `100+${String(kills / 24)}x48`,
        },
      ],
      promql_expr_test: [
        {
          expr: `count by (node) (${expr})`,
          eval_time: "48h",
          exp_samples: fires ? [{ labels: `{${node}}`, value: 1 }] : [],
        },
      ],
    })),
  });
});
