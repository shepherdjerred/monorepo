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

test("Starlight Karma Bot beta monitor settles after 5m of continuous availability, metrics scraping, and zero restarts", async () => {
  const monitor = ENVIRONMENT_MONITORS["starlight-karma-bot/beta"];
  if (!monitor) throw new Error("Missing starlight-karma-bot/beta monitor");
  expect(monitor.policy).toBe("hold");
  expect(monitor.alarms.matchers).toEqual({
    alertname: "~StarlightKarmaBot.*",
    environment: "beta",
  });
  const evidence = monitor.evidence.find(
    ({ key }) => key === "healthy-uptime-seconds",
  );
  if (!evidence) throw new Error("Missing healthy-uptime-seconds evidence");
  expect(evidence.threshold).toBe(300);

  const expr = renderMonitorQuery(evidence.query, {
    window: "5m",
    version: "1",
    gitSha: candidate,
    acceptedAt: 120,
  });

  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        name: "before threshold returns elapsed seconds (< 300), at threshold returns >= 300",
        interval: "1m",
        input_series: [
          replicas("beta", "1x12"),
          metricsUp("beta", "1x12"),
          restarts("beta", "0x12"),
        ],
        promql_expr_test: [
          {
            expr,
            eval_time: "5m",
            exp_samples: [{ labels: "{}", value: 180 }],
          },
          {
            expr,
            eval_time: "7m",
            exp_samples: [{ labels: "{}", value: 300 }],
          },
        ],
      },
      {
        name: "restart inside the 5m window resets evidence to 0",
        interval: "1m",
        input_series: [
          replicas("beta", "1x12"),
          metricsUp("beta", "1x12"),
          restarts("beta", "0x5 1x7"),
        ],
        promql_expr_test: [
          {
            expr,
            eval_time: "7m",
            exp_samples: [{ labels: "{}", value: 0 }],
          },
        ],
      },
      {
        name: "unavailable replica dip resets evidence to 0",
        interval: "1m",
        input_series: [
          replicas("beta", "1x4 0x1 1x7"),
          metricsUp("beta", "1x12"),
          restarts("beta", "0x12"),
        ],
        promql_expr_test: [
          {
            expr,
            eval_time: "7m",
            exp_samples: [{ labels: "{}", value: 0 }],
          },
        ],
      },
      {
        name: "missing metrics target resets evidence to 0",
        interval: "1m",
        input_series: [replicas("beta", "1x12"), restarts("beta", "0x12")],
        promql_expr_test: [
          {
            expr,
            eval_time: "7m",
            exp_samples: [{ labels: "{}", value: 0 }],
          },
        ],
      },
    ],
  });
});

test("Starlight Karma Bot prod monitor uses automatic rollback policy with a 10m stability window", async () => {
  const monitor = ENVIRONMENT_MONITORS["starlight-karma-bot/prod"];
  if (!monitor) throw new Error("Missing starlight-karma-bot/prod monitor");
  expect(monitor.policy).toBe("automatic");
  expect(monitor.alarms.matchers).toEqual({
    alertname: "~StarlightKarmaBot.*",
    environment: "prod",
  });
  const evidence = monitor.evidence.find(
    ({ key }) => key === "healthy-uptime-seconds",
  );
  if (!evidence) throw new Error("Missing healthy-uptime-seconds evidence");
  expect(evidence.threshold).toBe(600);

  const expr = renderMonitorQuery(evidence.query, {
    window: "10m",
    version: "1",
    gitSha: candidate,
    acceptedAt: 120,
  });

  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        name: "prod settles at 10m post-acceptance and ignores beta failures",
        interval: "1m",
        input_series: [
          replicas("prod", "1x15"),
          metricsUp("prod", "1x15"),
          restarts("prod", "0x15"),
          replicas("beta", "0x15"),
          metricsUp("beta", "0x15"),
          restarts("beta", "5x15"),
        ],
        promql_expr_test: [
          {
            expr,
            eval_time: "10m",
            exp_samples: [{ labels: "{}", value: 480 }],
          },
          {
            expr,
            eval_time: "12m",
            exp_samples: [{ labels: "{}", value: 600 }],
          },
        ],
      },
    ],
  });
});
