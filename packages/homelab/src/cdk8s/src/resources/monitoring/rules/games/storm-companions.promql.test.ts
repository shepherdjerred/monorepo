import { describe, expect, test } from "vitest";
import { getStormCompanionRuleGroups } from "./storm-companions.ts";
import {
  alertExpression,
  expectPromtoolFixturePass,
} from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/rules/platform/promtool-fixture.ts";

const rules = getStormCompanionRuleGroups().flatMap(
  (group) => group.rules ?? [],
);

function restarts(namespace: string, values: string) {
  return {
    series: `kube_pod_container_status_restarts_total{namespace="${namespace}",pod="${namespace}-0",container="app"}`,
    values,
  };
}

function throttling(namespace: string, throttledPerMinute: number) {
  const labels = `namespace="${namespace}",pod="${namespace}-0"`;
  return [
    {
      series: `container_cpu_cfs_throttled_periods_total{${labels},container="app"}`,
      values: `0+${String(throttledPerMinute)}x60`,
    },
    {
      series: `container_cpu_cfs_periods_total{${labels},container="app"}`,
      values: "0+600x60",
    },
    {
      // The pod-level series repeats its containers and must not count twice.
      series: `container_cpu_cfs_throttled_periods_total{${labels}}`,
      values: "0+600x60",
    },
  ];
}

function codes(outcome: string, perMinute: number) {
  return {
    series: `storm_account_codes_total{namespace="storm-account",outcome="${outcome}"}`,
    values: `0+${String(perMinute)}x60`,
  };
}

function refused(section: string, perMinute: number) {
  return {
    series: `storm_stats_ingest_refused_sections_total{namespace="storm-stats",section="${section}"}`,
    values: `0+${String(perMinute)}x60`,
  };
}

describe("storm companion alerts", () => {
  test("ships every alert as a warning with copy", () => {
    expect(rules.map((rule) => rule.alert)).toEqual([
      "StormCompanionRestarting",
      "StormCompanionCpuThrottled",
      "StormStatsSectionRefused",
      "StormAccountCodeGuessing",
    ]);
    const incomplete = rules.filter(
      ({ labels, annotations }) =>
        labels?.["severity"] !== "warning" ||
        !annotations?.["summary"] ||
        !annotations["description"],
    );
    expect(incomplete).toEqual([]);
  });

  test("a restart loop fires, a single restart and other namespaces do not", async () => {
    await expectPromtoolFixturePass({
      evaluation_interval: "1m",
      tests: [
        {
          interval: "1m",
          input_series: [
            restarts("storm-stats", "0+0x20 1+0x10 2+0x40"),
            restarts("storm-account", "0+0x20 1+0x51"),
            restarts("birmel", "0+1x70"),
          ],
          promql_expr_test: [
            {
              expr: alertExpression(rules, "StormCompanionRestarting"),
              eval_time: "50m",
              exp_samples: [
                {
                  labels: '{namespace="storm-stats",container="app"}',
                  value: 2,
                },
              ],
            },
          ],
        },
      ],
    });
  });

  test("throttling fires above a quarter of CPU periods", async () => {
    await expectPromtoolFixturePass({
      evaluation_interval: "1m",
      tests: [
        {
          interval: "1m",
          input_series: [
            ...throttling("storm-stats", 300),
            ...throttling("storm-forum", 60),
          ],
          promql_expr_test: [
            {
              expr: alertExpression(rules, "StormCompanionCpuThrottled"),
              eval_time: "40m",
              exp_samples: [
                {
                  labels: '{namespace="storm-stats",container="app"}',
                  value: 0.5,
                },
              ],
            },
          ],
        },
      ],
    });
  });

  test("a refused stats section fires and names the section", async () => {
    await expectPromtoolFixturePass({
      evaluation_interval: "1m",
      tests: [
        {
          interval: "1m",
          input_series: [refused("economy", 4), refused("towns", 0)],
          promql_expr_test: [
            {
              expr: alertExpression(rules, "StormStatsSectionRefused"),
              eval_time: "30m",
              exp_samples: [{ labels: '{section="economy"}', value: 60 }],
            },
          ],
        },
      ],
    });
  });

  test("code guessing fires for wrong codes from many networks, not for one network, refused tries or right codes", async () => {
    const at = (inputSeries: ReturnType<typeof codes>[], value?: number) => ({
      interval: "1m",
      input_series: inputSeries,
      promql_expr_test: [
        {
          expr: alertExpression(rules, "StormAccountCodeGuessing"),
          eval_time: "30m",
          exp_samples: value === undefined ? [] : [{ labels: "{}", value }],
        },
      ],
    });
    await expectPromtoolFixturePass({
      evaluation_interval: "1m",
      tests: [
        at([codes("wrong", 30)], 300),
        at([
          codes("wrong", 17),
          codes("limited", 500),
          codes("issued", 50),
          codes("right", 50),
        ]),
      ],
    });
  });
});
