import { describe, expect, test } from "vitest";
import { getMinecraftTsmcRuleGroups } from "./minecraft-tsmc.ts";
import {
  alertExpression,
  runPromtoolFixture,
} from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/platform/promtool-fixture.ts";

const rules = getMinecraftTsmcRuleGroups().flatMap(
  (group) => group.rules ?? [],
);
const ALERTS = [
  "TsmcTickTimeHigh",
  "TsmcTpsLow",
  "TsmcKeepaliveTimeoutSpike",
  "TsmcMainThreadStalled",
] as const;

const SCOPE = 'namespace="minecraft-tsmc"';

/** One scrape every minute for 30 minutes of either a healthy or a lagging server. */
function gameSeries(input: { lagging: boolean; replicas: number }) {
  const { lagging, replicas } = input;
  return [
    {
      series: `kube_statefulset_replicas{${SCOPE},statefulset="minecraft-tsmc"}`,
      values: `${String(replicas)}+0x30`,
    },
    {
      series: `thestorm_mspt_milliseconds{${SCOPE},pod="minecraft-tsmc-0",stat="avg"}`,
      values: lagging ? "65+0x30" : "20+0x30",
    },
    {
      // A single slow tick must not page on its own.
      series: `thestorm_mspt_milliseconds{${SCOPE},pod="minecraft-tsmc-0",stat="max"}`,
      values: "400+0x30",
    },
    {
      series: `thestorm_tps{${SCOPE},pod="minecraft-tsmc-0",window="5m"}`,
      values: lagging ? "15+0x30" : "20+0x30",
    },
    {
      // The 1m window alone is too noisy to page on.
      series: `thestorm_tps{${SCOPE},pod="minecraft-tsmc-0",window="1m"}`,
      values: "10+0x30",
    },
    {
      series: `thestorm_keepalive_timeouts_total{${SCOPE},pod="minecraft-tsmc-0"}`,
      values: lagging ? "0+1x30" : "0+0x30",
    },
    {
      series: `thestorm_health_sample_age_seconds{${SCOPE},pod="minecraft-tsmc-0"}`,
      values: lagging ? "90+0x30" : "5+0x30",
    },
  ];
}

function expectations(firing: boolean) {
  return ALERTS.map((name) => ({
    expr: `count(${alertExpression(rules, name)})`,
    eval_time: "20m",
    exp_samples: firing ? [{ labels: "{}", value: 1 }] : [],
  }));
}

describe("minecraft-tsmc game health alerts", () => {
  test("ships the four game-health alerts as warnings with copy", () => {
    expect(rules.map((rule) => rule.alert)).toEqual([...ALERTS]);
    for (const rule of rules) {
      expect(rule.labels, rule.alert).toEqual({ severity: "warning" });
      expect(rule.annotations?.["summary"], rule.alert).toMatch(/\S/u);
      expect(rule.annotations?.["description"], rule.alert).toMatch(/\S/u);
      expect(String(rule.expr.value), rule.alert).toContain(
        'unless on(namespace) (kube_statefulset_replicas{namespace="minecraft-tsmc",statefulset="minecraft-tsmc"} == 0)',
      );
    }
    expect(
      rules.find((rule) => rule.alert === "TsmcMainThreadStalled")?.for,
    ).toBe("2m");
  });

  test("fires on a lagging server, stays quiet when healthy or scaled to zero", async () => {
    await runPromtoolFixture({
      evaluation_interval: "1m",
      tests: [
        {
          interval: "1m",
          input_series: gameSeries({ lagging: true, replicas: 1 }),
          promql_expr_test: [
            ...expectations(true),
            {
              expr: alertExpression(rules, "TsmcTpsLow"),
              eval_time: "20m",
              exp_samples: [
                {
                  labels: `thestorm_tps{${SCOPE},pod="minecraft-tsmc-0",window="5m"}`,
                  value: 15,
                },
              ],
            },
          ],
        },
        {
          interval: "1m",
          input_series: gameSeries({ lagging: false, replicas: 1 }),
          promql_expr_test: expectations(false),
        },
        {
          interval: "1m",
          input_series: gameSeries({ lagging: true, replicas: 0 }),
          promql_expr_test: expectations(false),
        },
      ],
    });
  });
});
