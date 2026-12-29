import { expect, test } from "vitest";
import { getErrorsRuleGroups } from "./errors.ts";
import {
  alertExpression,
  expectPromtoolFixturePass,
} from "./platform/promtool-fixture.ts";

const rules = getErrorsRuleGroups().flatMap((group) => group.rules ?? []);

function total(project: string, values: string, pod = "errors-a") {
  return {
    series: `bugsink_project_digested_events{job="errors",project="${project}",pod="${pod}"}`,
    values,
  };
}

const http = (route: string, status: string, values: string) => ({
  series: `errors_http_request_duration_seconds_count{job="errors",route="${route}",status="${status}"}`,
  values,
});

const outcome = (status: string, values: string) => ({
  series: `errors_ingest_events_total{job="errors",status="${status}"}`,
  values,
});

test("a spike needs many events and far more than the project usually has", async () => {
  const expr = alertExpression(rules, "ErrorsEventSpike");
  await expectPromtoolFixturePass({
    evaluation_interval: "5m",
    tests: [
      {
        interval: "5m",
        // Sample 360 is 30 hours in. Each burst runs from there to 31 hours.
        input_series: [
          total("quiet-then-burst", "1000+0x360 1010+10x11"),
          total("quiet-then-few", "1000+0x360 1008+8x11"),
          // 240 an hour all day, then 480: high, but not five times higher.
          total("always-busy", "0+20x360 7240+40x11"),
          // A new pod reports the same total. That is not 5,000 new events.
          total("restarted", "5000+0x360 _x12"),
          total("restarted", "_x361 5000+0x11", "errors-b"),
          // A project added within the day has nothing to compare with.
          total("new-project", "_x300 0+0x60 10+10x11"),
        ],
        promql_expr_test: [
          { expr, eval_time: "30h", exp_samples: [] },
          {
            expr,
            eval_time: "31h",
            exp_samples: [
              { labels: '{project="quiet-then-burst"}', value: 120 },
              { labels: '{project="new-project"}', value: 120 },
            ],
          },
          { expr, eval_time: "33h", exp_samples: [] },
        ],
      },
    ],
  });
});

test("one failed request alerts, and restarts and readiness checks do not", async () => {
  const expr = alertExpression(rules, "ErrorsRequestsFailing");
  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        interval: "1m",
        input_series: [
          {
            series: 'errors_ingest_events_total{job="errors",status="error"}',
            values: "0x90 1x90",
          },
          {
            series:
              'errors_ingest_events_total{job="errors",status="accepted"}',
            values: "0+9x180",
          },
          http("/trpc/*", "200", "0+5x180"),
          http("/readyz", "503", "0+5x180"),
          http("/trpc/*", "500", "0x130 2x50"),
        ],
        promql_expr_test: [
          { expr, eval_time: "80m", exp_samples: [] },
          {
            expr: `count by (surface) (${expr})`,
            eval_time: "100m",
            exp_samples: [{ labels: '{surface="ingest"}', value: 1 }],
          },
          {
            expr: `count by (surface) (${expr})`,
            eval_time: "140m",
            exp_samples: [
              { labels: '{surface="ingest"}', value: 1 },
              { labels: '{surface="console"}', value: 1 },
            ],
          },
        ],
      },
    ],
  });
});

test("refused events alert by reason once they are more than a stray few", async () => {
  const expr = alertExpression(rules, "ErrorsEventsRefused");
  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        interval: "1m",
        input_series: [
          outcome("rate_limited", "0x60 50x60"),
          outcome("rejected", "0x60 5x60"),
          outcome("unauthorized", "0+100x120"),
          outcome("ignored", "0+100x120"),
        ],
        promql_expr_test: [
          { expr, eval_time: "50m", exp_samples: [] },
          {
            expr: `count by (status) (${expr})`,
            eval_time: "90m",
            exp_samples: [{ labels: '{status="rate_limited"}', value: 1 }],
          },
        ],
      },
    ],
  });
});

test("the new alerts warn", () => {
  for (const name of [
    "ErrorsEventSpike",
    "ErrorsRequestsFailing",
    "ErrorsEventsRefused",
  ])
    expect(rules.find((rule) => rule.alert === name)?.labels).toEqual({
      severity: "warning",
    });
});
