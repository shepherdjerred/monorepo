import { renderMonitorQuery } from "@shepherdjerred/delivery/model-contract";
import { expectPromtoolFixturePass } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/platform/promtool-fixture.ts";
import { expect, test } from "vitest";
import { ENVIRONMENT_MONITORS } from "./catalog-targets.ts";

const candidate = "a".repeat(40);

function replicas(stage: "beta" | "prod", values: string) {
  return {
    series: `kube_deployment_status_replicas_available{namespace="starlight-karma-bot-${stage}",deployment="starlight-karma-bot-${stage}-starlight-karma-bot-backend"}`,
    values,
  };
}

function metricsUp(stage: "beta" | "prod", values: string) {
  return {
    series: `up{namespace="starlight-karma-bot-${stage}",service="starlight-karma-bot-metrics"}`,
    values,
  };
}

function restarts(stage: "beta" | "prod", values: string) {
  return {
    series: `kube_pod_container_status_restarts_total{namespace="starlight-karma-bot-${stage}",pod="starlight-karma-bot-0",container="main"}`,
    values,
  };
}

function renderStarlightEvidenceExpr(
  stage: "beta" | "prod",
  expectedPolicy: "hold" | "automatic",
): string {
  const monitor = ENVIRONMENT_MONITORS[`starlight-karma-bot/${stage}`];
  if (!monitor) throw new Error(`Missing starlight-karma-bot/${stage} monitor`);
  expect(monitor.policy).toBe(expectedPolicy);
  expect(monitor.alarms.matchers).toEqual({
    alertname: "~StarlightKarmaBot.*",
    environment: stage,
  });
  const evidence = monitor.evidence.find(
    ({ key }) => key === "live-health-checks",
  );
  if (!evidence) throw new Error("Missing live-health-checks evidence");
  expect(evidence.threshold).toBe(1);
  return renderMonitorQuery(evidence.query, {
    window: "2m",
    version: "1",
    gitSha: candidate,
    acceptedAt: 120,
  });
}

test("Starlight Karma Bot beta monitor settles on post-acceptance live health evidence with no fixed bake", async () => {
  const expr = renderStarlightEvidenceExpr("beta", "hold");

  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        name: "pre-acceptance samples return 0; post-acceptance healthy scrape settles immediately",
        interval: "1m",
        input_series: [
          replicas("beta", "1x6"),
          metricsUp("beta", "1x6"),
          restarts("beta", "0x6"),
        ],
        promql_expr_test: [
          {
            expr,
            eval_time: "1m",
            exp_samples: [{ labels: "{}", value: 0 }],
          },
          {
            expr,
            eval_time: "2m",
            exp_samples: [{ labels: "{}", value: 1 }],
          },
        ],
      },
      {
        name: "restart inside the window blocks settlement",
        interval: "1m",
        input_series: [
          replicas("beta", "1x6"),
          metricsUp("beta", "1x6"),
          restarts("beta", "0x2 1x4"),
        ],
        promql_expr_test: [
          {
            expr,
            eval_time: "3m",
            exp_samples: [{ labels: "{}", value: 0 }],
          },
        ],
      },
      {
        name: "unavailable replica blocks settlement",
        interval: "1m",
        input_series: [
          replicas("beta", "1x2 0x4"),
          metricsUp("beta", "1x6"),
          restarts("beta", "0x6"),
        ],
        promql_expr_test: [
          {
            expr,
            eval_time: "3m",
            exp_samples: [{ labels: "{}", value: 0 }],
          },
        ],
      },
      {
        name: "missing metrics target blocks settlement",
        interval: "1m",
        input_series: [replicas("beta", "1x6"), restarts("beta", "0x6")],
        promql_expr_test: [
          {
            expr,
            eval_time: "3m",
            exp_samples: [{ labels: "{}", value: 0 }],
          },
        ],
      },
    ],
  });
});

test("Starlight Karma Bot prod monitor uses automatic rollback policy and isolates from beta failures", async () => {
  const expr = renderStarlightEvidenceExpr("prod", "automatic");

  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        name: "prod settles on post-acceptance health evidence and ignores beta failures",
        interval: "1m",
        input_series: [
          replicas("prod", "1x6"),
          metricsUp("prod", "1x6"),
          restarts("prod", "0x6"),
          replicas("beta", "0x6"),
          metricsUp("beta", "0x6"),
          restarts("beta", "5x6"),
        ],
        promql_expr_test: [
          {
            expr,
            eval_time: "1m",
            exp_samples: [{ labels: "{}", value: 0 }],
          },
          {
            expr,
            eval_time: "2m",
            exp_samples: [{ labels: "{}", value: 1 }],
          },
        ],
      },
    ],
  });
});
