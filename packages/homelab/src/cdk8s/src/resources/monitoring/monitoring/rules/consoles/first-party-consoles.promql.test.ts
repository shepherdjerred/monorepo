import { expect, test } from "vitest";
import {
  getFirstPartyConsoleRuleGroups,
  CONSOLE_5XX_THRESHOLD,
  CODE_REVIEW_FAILURE_THRESHOLD,
  CODE_REVIEW_COOLDOWN_THRESHOLD,
} from "./first-party-consoles.ts";
import {
  alertExpression,
  expectPromtoolFixturePass,
} from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/platform/promtool-fixture.ts";

const groups = getFirstPartyConsoleRuleGroups();
const rules = groups.flatMap((group) => group.rules ?? []);

test("ships expected rule groups and keeps all new alerts at warning or info severity", () => {
  expect(groups.map((g) => g.name)).toEqual([
    "first-party-consoles-availability",
    "first-party-consoles-databases",
    "first-party-consoles-errors",
    "first-party-consoles-automation",
  ]);

  expect(rules.map((r) => r.alert)).toEqual([
    "TrackerDown",
    "ExperimentsDown",
    "AgentsDown",
    "GolinkDown",
    "CiCacheDown",
    "TestEngineDown",
    "ChartsDown",
    "TrackerPostgreSQLNotReady",
    "ExperimentsPostgreSQLNotReady",
    "AgentsPostgreSQLNotReady",
    "GolinkPostgreSQLNotReady",
    "TestEnginePostgreSQLNotReady",
    "SecurityPostgreSQLNotReady",
    "MergePostgreSQLNotReady",
    "TrackerHigh5xxRate",
    "ExperimentsHigh5xxRate",
    "AgentsHigh5xxRate",
    "GolinkHigh5xxRate",
    "TestEngineHigh5xxRate",
    "ChartsHigh5xxRate",
    "CiCacheRequestErrors",
    "CodeReviewFailureRateHigh",
    "CodeReviewProviderCooldownsFrequent",
    "RenovateProposalWorkerUnavailable",
  ]);

  // Plan v5: new alerts must prove quiet before escalating or auto-opening incidents.
  for (const rule of rules) {
    expect(["warning", "info"]).toContain(rule.labels?.["severity"]);
    expect(rule.annotations?.["summary"]).toMatch(/\S/u);
    expect(rule.annotations?.["description"]).toMatch(/\S/u);
    expect(rule.for).toMatch(/^\d+m$/u);
  }
});

test("evaluates availability and database readiness alerts healthy, down, and absent", async () => {
  const trackerDown = alertExpression(rules, "TrackerDown");
  const golinkDown = alertExpression(rules, "GolinkDown");
  const chartsDown = alertExpression(rules, "ChartsDown");
  const trackerPg = alertExpression(rules, "TrackerPostgreSQLNotReady");
  const securityPg = alertExpression(rules, "SecurityPostgreSQLNotReady");
  const mergePg = alertExpression(rules, "MergePostgreSQLNotReady");

  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        interval: "1m",
        input_series: [
          {
            series: 'up{namespace="tracker",service="tracker"}',
            values: "1+0x15",
          },
          {
            series: 'up{namespace="golink",service="golink"}',
            values: "0+0x15",
          },
          // charts series omitted -> exercises absent(...)
          {
            series:
              'kube_statefulset_status_replicas_ready{namespace="tracker",statefulset="tracker-postgresql"}',
            values: "1+0x15",
          },
          {
            series:
              'kube_statefulset_status_replicas_ready{namespace="alert-dashboard",statefulset="security-postgresql"}',
            values: "0+0x15",
          },
          {
            series:
              'kube_statefulset_status_replicas_ready{namespace="alert-dashboard",statefulset="merge-postgresql"}',
            values: "1+0x15",
          },
        ],
        promql_expr_test: [
          { expr: `count(${trackerDown})`, eval_time: "10m", exp_samples: [] },
          {
            expr: `count(${golinkDown})`,
            eval_time: "10m",
            exp_samples: [{ labels: "{}", value: 1 }],
          },
          {
            expr: `count(${chartsDown})`,
            eval_time: "10m",
            exp_samples: [{ labels: "{}", value: 1 }],
          },
          { expr: `count(${trackerPg})`, eval_time: "10m", exp_samples: [] },
          {
            expr: `count(${securityPg})`,
            eval_time: "10m",
            exp_samples: [{ labels: "{}", value: 1 }],
          },
          { expr: `count(${mergePg})`, eval_time: "10m", exp_samples: [] },
        ],
      },
    ],
  });
});

test("evaluates HTTP 5xx and CI cache error alerts quiet below threshold and firing at threshold", async () => {
  const tracker5xx = alertExpression(rules, "TrackerHigh5xxRate");
  const testEngine5xx = alertExpression(rules, "TestEngineHigh5xxRate");
  const charts5xx = alertExpression(rules, "ChartsHigh5xxRate");
  const ciCacheErr = alertExpression(rules, "CiCacheRequestErrors");

  expect(CONSOLE_5XX_THRESHOLD).toBe(5);

  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        interval: "1m",
        input_series: [
          // Tracker: 200s only + 1 isolated 500 -> quiet
          {
            series: 'tracker_requests_total{route="trpc",status="200"}',
            values: "0+10x20",
          },
          {
            series: 'tracker_requests_total{route="trpc",status="500"}',
            values: "0 0 0 1+0x17",
          },
          // Test Engine: steady 500s -> firing
          {
            series:
              'test_engine_http_request_duration_seconds_count{method="POST",route="/api/ingest/run",status="500"}',
            values: "0+1x20",
          },
          // Charts: steady 503s -> firing
          {
            series:
              'charts_http_requests_total{method="PUT",route="/api/charts",status="503"}',
            values: "0+1x20",
          },
          // CI Cache: turbo hits only (quiet) + sccache errors (firing)
          {
            series:
              'ci_cache_requests_total{protocol="turbo",namespace="monorepo",op="get",outcome="hit"}',
            values: "0+20x20",
          },
          {
            series:
              'ci_cache_requests_total{protocol="sccache",namespace="monorepo",op="put",outcome="error"}',
            values: "0+1x20",
          },
        ],
        promql_expr_test: [
          { expr: `count(${tracker5xx})`, eval_time: "15m", exp_samples: [] },
          {
            expr: `count(${testEngine5xx})`,
            eval_time: "15m",
            exp_samples: [{ labels: "{}", value: 1 }],
          },
          {
            expr: `count(${charts5xx})`,
            eval_time: "15m",
            exp_samples: [{ labels: "{}", value: 1 }],
          },
          {
            expr: `count(${ciCacheErr})`,
            eval_time: "15m",
            exp_samples: [{ labels: "{}", value: 1 }],
          },
        ],
      },
    ],
  });
});

test("evaluates code-review and renovate automation alerts", async () => {
  const crFailure = alertExpression(rules, "CodeReviewFailureRateHigh");
  const crCooldown = alertExpression(
    rules,
    "CodeReviewProviderCooldownsFrequent",
  );
  const renovateWorker = alertExpression(
    rules,
    "RenovateProposalWorkerUnavailable",
  );

  expect(CODE_REVIEW_FAILURE_THRESHOLD).toBe(3);
  expect(CODE_REVIEW_COOLDOWN_THRESHOLD).toBe(3);

  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        // Healthy: successes only, single cooldown, worker available.
        interval: "1m",
        input_series: [
          {
            series:
              'pr_code_review_outcomes_total{result="success",reason="approved"}',
            values: "0+1x60",
          },
          {
            series:
              'pr_code_review_provider_cooldowns_total{provider="codex",reason="rate-limited"}',
            values: "0 0 1+0x58",
          },
          {
            series:
              'kube_deployment_spec_replicas{namespace="temporal",deployment="temporal-renovate-proposal-worker"}',
            values: "1+0x60",
          },
          {
            series:
              'kube_deployment_status_replicas_available{namespace="temporal",deployment="temporal-renovate-proposal-worker"}',
            values: "1+0x60",
          },
        ],
        promql_expr_test: [
          { expr: `count(${crFailure})`, eval_time: "60m", exp_samples: [] },
          { expr: `count(${crCooldown})`, eval_time: "60m", exp_samples: [] },
          {
            expr: `count(${renovateWorker})`,
            eval_time: "60m",
            exp_samples: [],
          },
        ],
      },
      {
        // Deliberate scale-to-zero on Renovate proposal worker stays quiet.
        interval: "1m",
        input_series: [
          {
            series:
              'kube_deployment_spec_replicas{namespace="temporal",deployment="temporal-renovate-proposal-worker"}',
            values: "0+0x15",
          },
          {
            series:
              'kube_deployment_status_replicas_available{namespace="temporal",deployment="temporal-renovate-proposal-worker"}',
            values: "0+0x15",
          },
        ],
        promql_expr_test: [
          {
            expr: `count(${renovateWorker})`,
            eval_time: "10m",
            exp_samples: [],
          },
        ],
      },
      {
        // Failing: repeated review failures, repeated cooldowns, worker unavailable.
        interval: "1m",
        input_series: [
          {
            series:
              'pr_code_review_outcomes_total{result="failure",reason="provider-error"}',
            values: "0+1x60",
          },
          {
            series:
              'pr_code_review_provider_cooldowns_total{provider="codex",reason="rate-limited"}',
            values: "0+1x60",
          },
          {
            series:
              'kube_deployment_spec_replicas{namespace="temporal",deployment="temporal-renovate-proposal-worker"}',
            values: "1+0x60",
          },
          {
            series:
              'kube_deployment_status_replicas_available{namespace="temporal",deployment="temporal-renovate-proposal-worker"}',
            values: "0+0x60",
          },
        ],
        promql_expr_test: [
          {
            expr: `count(${crFailure})`,
            eval_time: "60m",
            exp_samples: [{ labels: "{}", value: 1 }],
          },
          {
            expr: `count(${crCooldown})`,
            eval_time: "60m",
            exp_samples: [{ labels: "{}", value: 1 }],
          },
          {
            expr: `count(${renovateWorker})`,
            eval_time: "60m",
            exp_samples: [{ labels: "{}", value: 1 }],
          },
        ],
      },
    ],
  });
});
