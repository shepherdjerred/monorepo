import { expect, test } from "vitest";
import { getClusterHygieneRuleGroups } from "./cluster-hygiene.ts";
import {
  alertExpression,
  expectPromtoolFixturePass,
} from "./promtool-fixture.ts";

function clusterHygieneRule(alert: string) {
  const rule = getClusterHygieneRuleGroups()
    .flatMap((group) => group.rules ?? [])
    .find((entry) => entry.alert === alert);
  if (rule === undefined) throw new Error(`Missing ${alert}`);
  return rule;
}

test("Alloy unwind alerts fire on a full table, not on the normal plateau", async () => {
  const alerts = getClusterHygieneRuleGroups()
    .flatMap((group) => group.rules ?? [])
    .map((entry) => entry.alert);
  expect(alerts).not.toContain("AlloyUnwindTableHigh");
  expect(alerts).not.toContain("AlloyUnwindTableCritical");

  const rule = clusterHygieneRule("AlloyUnwindTableFull");
  expect(rule.labels?.["severity"]).toBe("warning");
  for (const entry of getClusterHygieneRuleGroups().flatMap(
    (group) => group.rules ?? [],
  )) {
    expect(entry.annotations?.["summary"]?.length ?? 0).toBeGreaterThan(0);
    expect(entry.annotations?.["description"]?.length ?? 0).toBeGreaterThan(0);
    expect(entry.annotations?.["message"]).toBeUndefined();
  }
  const labels = 'namespace="alloy",pod="alloy-a"';
  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      // 96.5% is where a busy production node settles; 16,383 is one entry
      // short of the 16,384-entry capacity.
      { size: 15_811, fires: false },
      { size: 16_383, fires: false },
      { size: 16_384, fires: true },
    ].map(({ size, fires }) => ({
      interval: "1m",
      input_series: [
        {
          series: `agent_unwind_info_array_size{${labels}}`,
          values: String(size),
        },
      ],
      promql_expr_test: [
        {
          expr: rule.expr.value,
          eval_time: "0m",
          exp_samples: fires
            ? [
                {
                  labels: `{__name__="agent_unwind_info_array_size",${labels}}`,
                  value: size,
                },
              ]
            : [],
        },
      ],
    })),
  });
});

/** A container that restarts once, an hour in, for `reason`. */
function restarted(namespace: string, reason: string) {
  const labels = `namespace="${namespace}",pod="app-0",container="app"`;
  return [
    {
      series: `kube_pod_container_status_restarts_total{${labels}}`,
      values: "0x59 1x300",
    },
    {
      series: `kube_pod_container_status_last_terminated_reason{${labels},reason="${reason}"}`,
      values: "_x59 1x300",
    },
  ];
}

test("ContainerOutOfMemory fires for a memory kill and clears after three hours", async () => {
  const rule = clusterHygieneRule("ContainerOutOfMemory");
  const expression = alertExpression([rule], "ContainerOutOfMemory");
  expect(rule.labels?.["severity"]).toBe("warning");
  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      { namespace: "loki", reason: "OOMKilled", at: "50m", fires: false },
      { namespace: "loki", reason: "OOMKilled", at: "70m", fires: true },
      { namespace: "loki", reason: "OOMKilled", at: "5h", fires: false },
      { namespace: "loki", reason: "Error", at: "70m", fires: false },
      { namespace: "scout-beta", reason: "OOMKilled", at: "70m", fires: false },
    ].map(({ namespace, reason, at, fires }) => ({
      interval: "1m",
      input_series: restarted(namespace, reason),
      promql_expr_test: [
        {
          // The value is an extrapolated restart count; only firing matters.
          expr: `(${expression}) > bool 0`,
          eval_time: at,
          exp_samples: fires
            ? [
                {
                  labels: `{namespace="${namespace}",pod="app-0",container="app"}`,
                  value: 1,
                },
              ]
            : [],
        },
      ],
    })),
  });
});
