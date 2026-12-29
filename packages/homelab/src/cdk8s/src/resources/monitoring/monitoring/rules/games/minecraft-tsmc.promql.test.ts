import { describe, expect, test } from "vitest";
import { getMinecraftTsmcRuleGroups } from "./minecraft-tsmc.ts";
import {
  alertExpression,
  expectPromtoolFixturePass,
} from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/platform/promtool-fixture.ts";

const rules = getMinecraftTsmcRuleGroups().flatMap(
  (group) => group.rules ?? [],
);
const ALERTS = [
  "TsmcTickTimeHigh",
  "TsmcTpsLow",
  "TsmcKeepaliveTimeoutSpike",
  "TsmcMainThreadFroze",
  "TsmcDependencyFailing",
  "TsmcRestarted",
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
      // One freeze, at minute 15.
      series: `thestorm_main_thread_stalls_total{${SCOPE},pod="minecraft-tsmc-0"}`,
      values: lagging ? "0+0x14 1+0x15" : "0+0x30",
    },
    {
      series: `thestorm_dependency_requests_total{${SCOPE},pod="minecraft-tsmc-0",dependency="stats_export",outcome="failure"}`,
      values: "0+1x30",
    },
    {
      // Failures among successes are retries, not an outage.
      series: `thestorm_dependency_requests_total{${SCOPE},pod="minecraft-tsmc-0",dependency="stats_export",outcome="success"}`,
      values: lagging ? "0+0x30" : "0+1x30",
    },
    {
      series: `kube_pod_container_status_restarts_total{${SCOPE},pod="minecraft-tsmc-0",container="minecraft-tsmc",uid="a"}`,
      values: lagging ? "0+0x14 1+0x15" : "0+0x30",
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

/** The `/metrics` scrape target, ready replicas and desired replicas. */
function targetSeries(input: {
  up: string | undefined;
  ready: number;
  replicas: number;
}) {
  const series = [
    {
      series: `kube_statefulset_replicas{${SCOPE},statefulset="minecraft-tsmc"}`,
      values: `${String(input.replicas)}+0x30`,
    },
    {
      series: `kube_statefulset_status_replicas_ready{${SCOPE},statefulset="minecraft-tsmc"}`,
      values: `${String(input.ready)}+0x30`,
    },
  ];
  return input.up === undefined
    ? series
    : [
        ...series,
        {
          series: `up{${SCOPE},service="minecraft-tsmc",pod="minecraft-tsmc-0"}`,
          values: input.up,
        },
      ];
}

function targetDownFires(firing: boolean) {
  return [
    {
      expr: `count(${alertExpression(rules, "TsmcMetricsTargetDown")})`,
      eval_time: "20m",
      exp_samples: firing ? [{ labels: "{}", value: 1 }] : [],
    },
  ];
}

describe("minecraft-tsmc game health alerts", () => {
  test("ships the game-health alerts as warnings with copy", () => {
    expect(rules.map((rule) => rule.alert)).toEqual([
      ...ALERTS,
      "TsmcMetricsTargetDown",
    ]);
    for (const rule of rules) {
      expect(rule.labels, rule.alert).toEqual({ severity: "warning" });
      expect(rule.annotations?.["summary"], rule.alert).toMatch(/\S/u);
      expect(rule.annotations?.["description"], rule.alert).toMatch(/\S/u);
      expect(String(rule.expr.value), rule.alert).toContain(
        'unless on(namespace) (kube_statefulset_replicas{namespace="minecraft-tsmc",statefulset="minecraft-tsmc"} == 0)',
      );
    }
    // A freeze or a restart is over before any hold could elapse.
    for (const alert of ["TsmcMainThreadFroze", "TsmcRestarted"]) {
      const rule = rules.find((candidate) => candidate.alert === alert);
      expect(rule, alert).toBeDefined();
      expect(rule?.for, alert).toBeUndefined();
    }
    expect(
      rules.find((rule) => rule.alert === "TsmcMetricsTargetDown")?.for,
    ).toBe("5m");
  });

  test("fires on a lagging server, stays quiet when healthy or scaled to zero", async () => {
    await expectPromtoolFixturePass({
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

  test("the first events after a restart count, and a rollout is not a restart", async () => {
    await expectPromtoolFixturePass({
      evaluation_interval: "1m",
      tests: [
        {
          interval: "1m",
          input_series: [
            {
              // The plugin creates its counters at zero, so the first burst shows.
              series: `thestorm_keepalive_timeouts_total{${SCOPE},pod="minecraft-tsmc-0"}`,
              values: "_x10 0 6+0x18",
            },
            {
              series: `thestorm_main_thread_stalls_total{${SCOPE},pod="minecraft-tsmc-0"}`,
              values: "_x10 0 1+0x18",
            },
            {
              series: `kube_pod_container_status_restarts_total{${SCOPE},pod="minecraft-tsmc-0",container="minecraft-tsmc",uid="old"}`,
              values: "2+0x10 stale",
            },
            {
              series: `kube_pod_container_status_restarts_total{${SCOPE},pod="minecraft-tsmc-0",container="minecraft-tsmc",uid="new"}`,
              values: "_x10 0+0x19",
            },
          ],
          promql_expr_test: [
            {
              expr: `count(${alertExpression(rules, "TsmcKeepaliveTimeoutSpike")})`,
              eval_time: "18m",
              exp_samples: [{ labels: "{}", value: 1 }],
            },
            {
              expr: `count(${alertExpression(rules, "TsmcMainThreadFroze")})`,
              eval_time: "18m",
              exp_samples: [{ labels: "{}", value: 1 }],
            },
            {
              expr: `count(${alertExpression(rules, "TsmcRestarted")})`,
              eval_time: "18m",
              exp_samples: [],
            },
          ],
        },
      ],
    });
  });

  test("target down fires only while a ready pod is not scraped", async () => {
    await expectPromtoolFixturePass({
      evaluation_interval: "1m",
      tests: [
        {
          // The scrape fails against a ready pod.
          interval: "1m",
          input_series: targetSeries({ up: "0+0x30", ready: 1, replicas: 1 }),
          promql_expr_test: targetDownFires(true),
        },
        {
          // No target at all, as when the ServiceMonitor or Service port is gone.
          interval: "1m",
          input_series: targetSeries({ up: undefined, ready: 1, replicas: 1 }),
          promql_expr_test: targetDownFires(true),
        },
        {
          interval: "1m",
          input_series: targetSeries({ up: "1+0x30", ready: 1, replicas: 1 }),
          promql_expr_test: targetDownFires(false),
        },
        {
          // Paper still loading worlds: the pod is not ready yet.
          interval: "1m",
          input_series: targetSeries({ up: "0+0x30", ready: 0, replicas: 1 }),
          promql_expr_test: targetDownFires(false),
        },
        {
          // Scaled to zero for maintenance, with a ready pod still terminating.
          interval: "1m",
          input_series: targetSeries({ up: undefined, ready: 1, replicas: 0 }),
          promql_expr_test: targetDownFires(false),
        },
      ],
    });
  });
});
