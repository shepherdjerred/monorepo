import { expect, test } from "vitest";
import {
  CONSOLE_LATENCY_MIN_REQUESTS,
  CONSOLE_P95_LATENCY_THRESHOLD_SECONDS,
  CONSOLE_TELEMETRY_ISSUES_THRESHOLD,
  getConsoleLatencyRuleGroups,
} from "./console-latency.ts";
import { INCIDENT_ALERTNAMES } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/incidents-alerts.ts";
import {
  alertExpression,
  expectPromtoolFixturePass,
} from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/platform/promtool-fixture.ts";

const groups = getConsoleLatencyRuleGroups();
const rules = groups.flatMap((group) => group.rules ?? []);

type HistogramSeriesInput = {
  readonly metric: string;
  readonly service: string;
  readonly route: string;
  readonly le1Increment: number;
  readonly le25Increment: number;
  readonly infIncrement: number;
  readonly steps: number;
};

function makeHistogramSeries(
  input: HistogramSeriesInput,
): { readonly series: string; readonly values: string }[] {
  const baseLabels = `service="${input.service}",method="GET",route="${input.route}",status="200"`;
  return [
    {
      series: `${input.metric}_bucket{${baseLabels},le="1"}`,
      values: `0+${String(input.le1Increment)}x${String(input.steps)}`,
    },
    {
      series: `${input.metric}_bucket{${baseLabels},le="2.5"}`,
      values: `0+${String(input.le25Increment)}x${String(input.steps)}`,
    },
    {
      series: `${input.metric}_bucket{${baseLabels},le="+Inf"}`,
      values: `0+${String(input.infIncrement)}x${String(input.steps)}`,
    },
    {
      series: `${input.metric}_count{${baseLabels}}`,
      values: `0+${String(input.infIncrement)}x${String(input.steps)}`,
    },
  ];
}

test("ships expected rule groups, thresholds, and non-paging severities", () => {
  expect(groups.map((g) => g.name)).toEqual([
    "first-party-consoles-latency",
    "first-party-consoles-telemetry",
  ]);

  expect(rules.map((r) => r.alert)).toEqual([
    "ConsoleHighLatency",
    "ConsoleTelemetryIssuesElevated",
  ]);

  expect(CONSOLE_P95_LATENCY_THRESHOLD_SECONDS).toBe(1.5);
  expect(CONSOLE_LATENCY_MIN_REQUESTS).toBe(20);
  expect(CONSOLE_TELEMETRY_ISSUES_THRESHOLD).toBe(25);

  const latencyRule = rules.find((r) => r.alert === "ConsoleHighLatency");
  const telemetryRule = rules.find(
    (r) => r.alert === "ConsoleTelemetryIssuesElevated",
  );
  expect(latencyRule?.labels?.["severity"]).toBe("warning");
  expect(latencyRule?.for).toBe("15m");
  expect(telemetryRule?.labels?.["severity"]).toBe("info");
  expect(telemetryRule?.for).toBe("15m");

  // Plan v5 E27: new alerts must prove quiet before auto-opening incidents.
  for (const rule of rules) {
    expect(INCIDENT_ALERTNAMES).not.toContain(rule.alert);
    expect(rule.annotations?.["summary"]).toMatch(/\S/u);
    expect(rule.annotations?.["description"]).toMatch(/\S/u);
  }
});

test("ConsoleHighLatency fires on slow high-volume routes and stays quiet for fast, low-volume, or excluded routes", async () => {
  const highLatency = alertExpression(rules, "ConsoleHighLatency");

  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        interval: "1m",
        input_series: [
          // Slow + high volume (30 reqs/10m, all > 1s and <= 2.5s -> p95 ~2.425s): MUST FIRE
          ...makeHistogramSeries({
            metric: "experiments_http_request_duration_seconds",
            service: "experiments",
            route: "/api/experiments",
            le1Increment: 0,
            le25Increment: 3,
            infIncrement: 3,
            steps: 15,
          }),
          // Second console prefix, slow + high volume (25 reqs/10m -> >= 20 floor): MUST FIRE
          ...makeHistogramSeries({
            metric: "test_engine_http_request_duration_seconds",
            service: "test-engine",
            route: "/api/ingest/run",
            le1Increment: 0,
            le25Increment: 3,
            infIncrement: 3,
            steps: 15,
          }),
          // Slow + low volume (10 reqs/10m < 20 floor): MUST STAY QUIET
          ...makeHistogramSeries({
            metric: "golink_http_request_duration_seconds",
            service: "golink",
            route: "/api/links/:short",
            le1Increment: 0,
            le25Increment: 1,
            infIncrement: 1,
            steps: 15,
          }),
          // Fast + high volume (50 reqs/10m, all <= 1s): MUST STAY QUIET
          ...makeHistogramSeries({
            metric: "agents_http_request_duration_seconds",
            service: "agents",
            route: "/api/runs",
            le1Increment: 5,
            le25Increment: 5,
            infIncrement: 5,
            steps: 15,
          }),
          // Slow + high volume on excluded routes (static, spa, unmatched): MUST STAY QUIET
          ...makeHistogramSeries({
            metric: "experiments_http_request_duration_seconds",
            service: "experiments",
            route: "static",
            le1Increment: 0,
            le25Increment: 3,
            infIncrement: 3,
            steps: 15,
          }),
          ...makeHistogramSeries({
            metric: "experiments_http_request_duration_seconds",
            service: "experiments",
            route: "spa",
            le1Increment: 0,
            le25Increment: 3,
            infIncrement: 3,
            steps: 15,
          }),
          ...makeHistogramSeries({
            metric: "experiments_http_request_duration_seconds",
            service: "experiments",
            route: "unmatched",
            le1Increment: 0,
            le25Increment: 3,
            infIncrement: 3,
            steps: 15,
          }),
        ],
        promql_expr_test: [
          {
            expr: `count by (service, route) (${highLatency})`,
            eval_time: "12m",
            exp_samples: [
              {
                labels: '{route="/api/experiments",service="experiments"}',
                value: 1,
              },
              {
                labels: '{route="/api/ingest/run",service="test-engine"}',
                value: 1,
              },
            ],
          },
        ],
      },
    ],
  });
});

test("ConsoleTelemetryIssuesElevated fires at threshold and stays quiet below threshold", async () => {
  const telemetryIssues = alertExpression(
    rules,
    "ConsoleTelemetryIssuesElevated",
  );

  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        interval: "1m",
        input_series: [
          // 15 issues over 15m (< 25 threshold): MUST STAY QUIET
          {
            series:
              'analytics_console_telemetry_issues_total{console="golink",reason="unknown_event"}',
            values: "0+1x20",
          },
          // 30 issues over 15m (>= 25 threshold): MUST FIRE
          {
            series:
              'analytics_console_telemetry_issues_total{console="tracker",reason="dropped"}',
            values: "0+2x20",
          },
        ],
        promql_expr_test: [
          {
            expr: `count by (console, reason) (${telemetryIssues})`,
            eval_time: "15m",
            exp_samples: [
              {
                labels: '{console="tracker",reason="dropped"}',
                value: 1,
              },
            ],
          },
        ],
      },
    ],
  });
});
