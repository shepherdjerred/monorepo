import { expect, test } from "vitest";
import { expectPromtoolFixturePass } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/platform/promtool-fixture.ts";
import { getMediaRuleGroups } from "./automation.ts";

function requireMediaExpression(alert: string): string {
  const expression = getMediaRuleGroups()
    .flatMap((group) => group.rules ?? [])
    .find((rule) => rule.alert === alert)?.expr.value;
  if (typeof expression !== "string") {
    throw new TypeError(`Missing ${alert} expression`);
  }
  return expression;
}

test("watch alerts distinguish stale evidence from fresh and unneeded observations", async () => {
  const expression = requireMediaExpression("MediaWatchEvidenceStale");
  const labels = '{namespace="media",pod="media-api"}';
  const cases = [
    {
      name: "missing evidence on a household library",
      timestamp: 0,
      required: 1,
      expected: [{ labels, value: 1200 }],
    },
    {
      name: "fresh evidence",
      timestamp: 1140,
      required: 1,
      expected: [],
    },
    {
      name: "no non-owner requesters",
      timestamp: 0,
      required: 0,
      expected: [],
    },
  ];
  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: cases.map((entry) => ({
      name: entry.name,
      interval: "1m",
      input_series: [
        {
          series: `media_watch_evidence_oldest_timestamp_seconds${labels}`,
          values: `${String(entry.timestamp)}+0x20`,
        },
        {
          series: `media_watch_evidence_required${labels}`,
          values: `${String(entry.required)}+0x20`,
        },
      ],
      promql_expr_test: [
        { expr: expression, eval_time: "20m", exp_samples: entry.expected },
      ],
    })),
  });
});

test("reconciliation alerts collapse pod rollouts to namespace", async () => {
  const expression = requireMediaExpression(
    "MediaOperationsNeedReconciliation",
  );
  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        name: "two pods during rollout collapses to one namespace series",
        interval: "1m",
        input_series: [
          {
            series:
              'media_operations_reconciling{namespace="media",pod="media-api-old"}',
            values: "63+0x20",
          },
          {
            series:
              'media_operations_reconciling{namespace="media",pod="media-api-new"}',
            values: "63+0x20",
          },
        ],
        promql_expr_test: [
          {
            expr: expression,
            eval_time: "20m",
            exp_samples: [{ labels: '{namespace="media"}', value: 63 }],
          },
        ],
      },
    ],
  });
});

test("lost-interest hold alert fires past 14 days, collapses rollouts, and stays quiet for normal holds", async () => {
  const expression = requireMediaExpression(
    "MediaPlaybackLostInterestHoldStuck",
  );
  expect(expression).toContain("media_playback_lost_interest_hold_seconds");
  const fourteenDays = 14 * 86_400;
  const fifteenDays = 15 * 86_400;
  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        name: "no active hold stays silent",
        interval: "1m",
        input_series: [
          {
            series:
              'media_playback_lost_interest_hold_seconds{namespace="media",pod="media-api"}',
            values: "0+0x20",
          },
        ],
        promql_expr_test: [
          { expr: expression, eval_time: "20m", exp_samples: [] },
        ],
      },
      {
        name: "14-day boundary does not fire",
        interval: "1m",
        input_series: [
          {
            series:
              'media_playback_lost_interest_hold_seconds{namespace="media",pod="media-api"}',
            values: `${String(fourteenDays)}+0x20`,
          },
        ],
        promql_expr_test: [
          { expr: expression, eval_time: "20m", exp_samples: [] },
        ],
      },
      {
        name: "15-day hold across two rollout pods collapses to one namespace series",
        interval: "1m",
        input_series: [
          {
            series:
              'media_playback_lost_interest_hold_seconds{namespace="media",pod="media-api-old"}',
            values: `${String(fifteenDays)}+0x20`,
          },
          {
            series:
              'media_playback_lost_interest_hold_seconds{namespace="media",pod="media-api-new"}',
            values: `${String(fifteenDays)}+0x20`,
          },
        ],
        promql_expr_test: [
          {
            expr: expression,
            eval_time: "20m",
            exp_samples: [
              { labels: '{namespace="media"}', value: fifteenDays },
            ],
          },
        ],
      },
    ],
  });
});

function pageRequests(method: string, outcome: string): string {
  return `media_http_requests_total{namespace="media",pod="media-api",method="${method}",route="/api/v1/requests",outcome="${outcome}"}`;
}

test("page alert summaries escape Prometheus templates for Helm", () => {
  const rules = getMediaRuleGroups().flatMap((group) => group.rules ?? []);
  for (const alert of [
    "MediaPageRequestsFailing",
    "MediaPageRequestsSlow",
    "MediaPageRequestsRefused",
  ]) {
    const summary = rules.find((rule) => rule.alert === alert)?.annotations?.[
      "summary"
    ];
    if (typeof summary !== "string") {
      throw new TypeError(`Missing ${alert} summary`);
    }
    expect(summary).toContain('{{ "{{" }}');
    expect(summary).not.toMatch(/\{\{ \$labels/u);
  }
});

test("page alerts fire on repeated failures, slow reads, and refused reads, not on one bad answer", async () => {
  const failing = requireMediaExpression("MediaPageRequestsFailing");
  const slow = requireMediaExpression("MediaPageRequestsSlow");
  const refused = requireMediaExpression("MediaPageRequestsRefused");
  const failed = '{namespace="media",method="GET",route="/api/v1/requests"}';
  const readRoute = '{namespace="media",route="/api/v1/requests"}';
  const cases = [
    {
      expr: failing,
      input: pageRequests("GET", "failed"),
      values: "0x10 1x30",
    },
    {
      expr: failing,
      input: pageRequests("GET", "failed"),
      values: "0x10 3x30",
      labels: failed,
      value: 3,
    },
    { expr: failing, input: pageRequests("GET", "ok"), values: "0x10 90x30" },
    { expr: slow, input: pageRequests("GET", "slow"), values: "0x30 2x50" },
    { expr: slow, input: pageRequests("POST", "slow"), values: "0x30 9x50" },
    {
      expr: slow,
      input: pageRequests("GET", "slow"),
      values: "0x30 9x50",
      labels: readRoute,
      value: 9,
    },
    {
      expr: refused,
      input: pageRequests("GET", "refused"),
      values: "0x10 1x30",
    },
    {
      expr: refused,
      input: pageRequests("POST", "refused"),
      values: "0x10 3x30",
    },
    {
      expr: refused,
      input: pageRequests("GET", "refused"),
      values: "0x10 3x30",
      labels: readRoute,
      value: 3,
    },
  ];
  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: cases.map((entry, index) => ({
      name: `case ${String(index)}`,
      interval: "1m",
      input_series: [{ series: entry.input, values: entry.values }],
      promql_expr_test: [
        {
          expr: `round(${entry.expr})`,
          eval_time: entry.expr === slow ? "65m" : "35m",
          exp_samples:
            entry.labels === undefined
              ? []
              : [{ labels: entry.labels, value: entry.value }],
        },
      ],
    })),
  });
});
