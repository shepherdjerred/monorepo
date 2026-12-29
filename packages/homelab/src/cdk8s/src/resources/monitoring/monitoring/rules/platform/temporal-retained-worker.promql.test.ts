import { expect, test } from "vitest";
import { getTemporalRuleGroups } from "./temporal.ts";
import { expectPromtoolFixturePass } from "./promtool-fixture.ts";
import { RETAINED_WORKFLOW_WORKER_HOST_LIMIT } from "./temporal-worker-health.ts";

function retainedHostSeries(
  namespace: string,
  count: number,
  replicas: number,
) {
  return Array.from({ length: count }, (_, index) => ({
    series: `kube_deployment_spec_replicas{namespace="${namespace}",deployment="${namespace}-delivery-wf-retained-${index.toString(16).padStart(12, "0")}"}`,
    values: String(replicas),
  }));
}

test.each(["temporal", "scout-beta", "scout-prod"])(
  "%s retained health follows native desired replicas without Git build slots",
  async (namespace) => {
    const rule = getTemporalRuleGroups()
      .flatMap((group) => group.rules ?? [])
      .find(
        (entry) =>
          entry.alert === "TemporalRetainedWorkflowWorkerUnavailable" &&
          entry.labels?.["worker_namespace"] === namespace,
      );
    if (rule === undefined)
      throw new Error("Missing native retained-host alert");
    const deployment = `${namespace}-delivery-wf-retained-aaaaaaaaaaaa`;
    const labels = `namespace="${namespace}",deployment="${deployment}"`;
    const series = (name: string, value: number) => ({
      series: `${name}{${labels}}`,
      values: String(value),
    });
    await expectPromtoolFixturePass({
      evaluation_interval: "1m",
      tests: [
        { desired: 1, available: 1, fires: false },
        { desired: 1, available: 0, fires: true },
        { desired: 1, available: undefined, fires: true },
        { desired: 0, available: 0, fires: false },
        { desired: undefined, available: undefined, fires: false },
      ].map(({ desired, available, fires }) => ({
        interval: "1m",
        input_series: [
          ...(desired === undefined
            ? []
            : [series("kube_deployment_spec_replicas", desired)]),
          ...(available === undefined
            ? []
            : [series("kube_deployment_status_replicas_available", available)]),
          {
            series: `kube_deployment_status_replicas_available{namespace="${namespace}",deployment="${namespace}-delivery-wf-retained-bbbbbbbbbbbb"}`,
            values: "1",
          },
        ],
        promql_expr_test: [
          {
            expr: rule.expr.value,
            eval_time: "0m",
            exp_samples: fires
              ? [
                  {
                    labels: `{__name__="kube_deployment_spec_replicas",${labels}}`,
                    value: 1,
                  },
                ]
              : [],
          },
        ],
      })),
    });
    expect(rule.labels?.["severity"]).toBe("warning");
  },
);

test("retained-host count alert fires per namespace only above the limit", async () => {
  const rule = getTemporalRuleGroups()
    .flatMap((group) => group.rules ?? [])
    .find(
      (entry) => entry.alert === "TemporalRetainedWorkflowWorkersAccumulating",
    );
  if (rule === undefined) throw new Error("Missing retained-host count alert");
  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        interval: "1m",
        input_series: [
          ...retainedHostSeries(
            "temporal",
            RETAINED_WORKFLOW_WORKER_HOST_LIMIT + 1,
            1,
          ),
          ...retainedHostSeries(
            "scout-prod",
            RETAINED_WORKFLOW_WORKER_HOST_LIMIT,
            1,
          ),
          ...retainedHostSeries(
            "scout-beta",
            RETAINED_WORKFLOW_WORKER_HOST_LIMIT + 5,
            0,
          ),
        ],
        promql_expr_test: [
          {
            expr: rule.expr.value,
            eval_time: "0m",
            exp_samples: [
              {
                labels: '{namespace="temporal"}',
                value: RETAINED_WORKFLOW_WORKER_HOST_LIMIT + 1,
              },
            ],
          },
        ],
      },
    ],
  });
  expect(rule.for).toBe("2h");
});
