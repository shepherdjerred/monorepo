import { expect, test } from "vitest";
import { alertExpression, runPromtoolFixture } from "./promtool-fixture.ts";
import {
  getWebInsightsRuleGroups,
  WEB_INSIGHTS_AI_BOT_5XX_EXPR,
  WEB_INSIGHTS_ALERT_FOR,
  WEB_INSIGHTS_MONITOR_STALE_EXPR,
  WEB_INSIGHTS_PSI_SCORE_LOW_EXPR,
  WEB_INSIGHTS_STALE_SECONDS,
} from "./web-insights.ts";

const constant = (value: number) => `${String(value)}+0x10`;

type PromSeries = {
  readonly series: string;
  readonly values: string;
};

async function evaluate(
  inputSeries: readonly PromSeries[],
  expectations: Readonly<
    Record<string, readonly { labels: string; value: number }[]>
  >,
) {
  await runPromtoolFixture({
    evaluation_interval: "1m",
    tests: [
      {
        interval: "1m",
        input_series: [...inputSeries],
        promql_expr_test: Object.entries(expectations).map(
          ([expr, samples]) => ({
            expr,
            eval_time: "5m",
            exp_samples: samples,
          }),
        ),
      },
    ],
  });
}

function freshSourceTimestamps(
  pod = "infra-worker-0",
  timestamp = 100,
): PromSeries[] {
  return ["gsc", "bing", "cloudflare", "psi"].map((source) => ({
    series: `web_insights_last_run_timestamp_seconds{namespace="temporal",pod="${pod}",source="${source}"}`,
    values: constant(timestamp),
  }));
}

test("ships annotated alerts wired to the exported PromQL expressions", () => {
  const rules = getWebInsightsRuleGroups().flatMap(
    (group) => group.rules ?? [],
  );
  expect(rules.map((rule) => rule.alert)).toEqual([
    "WebInsightsAiBot5xxRateHigh",
    "WebInsightsPsiScoreLow",
    "WebInsightsMonitorStale",
  ]);
  expect(alertExpression(rules, "WebInsightsAiBot5xxRateHigh")).toBe(
    WEB_INSIGHTS_AI_BOT_5XX_EXPR,
  );
  expect(alertExpression(rules, "WebInsightsPsiScoreLow")).toBe(
    WEB_INSIGHTS_PSI_SCORE_LOW_EXPR,
  );
  expect(alertExpression(rules, "WebInsightsMonitorStale")).toBe(
    WEB_INSIGHTS_MONITOR_STALE_EXPR,
  );
  for (const rule of rules) {
    expect(rule.annotations?.["summary"]).toMatch(/\S/u);
    expect(rule.annotations?.["description"]).toMatch(/\S/u);
    expect(rule.labels).toEqual({ severity: "warning" });
    expect(rule.for).toBe("25h");
  }
  expect(WEB_INSIGHTS_ALERT_FOR).toBe("25h");
  expect(WEB_INSIGHTS_STALE_SECONDS).toBe(36 * 3600);
});

test("WebInsightsAiBot5xxRateHigh fires only for ai_search with >=5% 5xx and >=10 requests on newest pod", async () => {
  await evaluate(
    [
      ...freshSourceTimestamps("infra-worker-old", 100),
      ...freshSourceTimestamps("infra-worker-new", 200),
      // Old pod had high error rate on sjer.red — must be ignored once new pod reports clean.
      {
        series:
          'web_insights_ai_bot_error_rate_24h{namespace="temporal",pod="infra-worker-old",host="sjer.red",bot_category="ai_search"}',
        values: constant(0.25),
      },
      {
        series:
          'web_insights_ai_bot_requests_24h{namespace="temporal",pod="infra-worker-old",host="sjer.red",bot_category="ai_search"}',
        values: constant(40),
      },
      // New pod: sjer.red healthy, ts-mc.net below min-requests threshold (5 < 10),
      // scout-for-lol.com ai_training high errors (ignored), docs.ts-mc.net firing.
      {
        series:
          'web_insights_ai_bot_error_rate_24h{namespace="temporal",pod="infra-worker-new",host="sjer.red",bot_category="ai_search"}',
        values: constant(0.01),
      },
      {
        series:
          'web_insights_ai_bot_requests_24h{namespace="temporal",pod="infra-worker-new",host="sjer.red",bot_category="ai_search"}',
        values: constant(50),
      },
      {
        series:
          'web_insights_ai_bot_error_rate_24h{namespace="temporal",pod="infra-worker-new",host="ts-mc.net",bot_category="ai_search"}',
        values: constant(0.2),
      },
      {
        series:
          'web_insights_ai_bot_requests_24h{namespace="temporal",pod="infra-worker-new",host="ts-mc.net",bot_category="ai_search"}',
        values: constant(5),
      },
      {
        series:
          'web_insights_ai_bot_error_rate_24h{namespace="temporal",pod="infra-worker-new",host="scout-for-lol.com",bot_category="ai_training"}',
        values: constant(0.5),
      },
      {
        series:
          'web_insights_ai_bot_requests_24h{namespace="temporal",pod="infra-worker-new",host="scout-for-lol.com",bot_category="ai_training"}',
        values: constant(100),
      },
      {
        series:
          'web_insights_ai_bot_error_rate_24h{namespace="temporal",pod="infra-worker-new",host="docs.ts-mc.net",bot_category="ai_search"}',
        values: constant(0.08),
      },
      {
        series:
          'web_insights_ai_bot_requests_24h{namespace="temporal",pod="infra-worker-new",host="docs.ts-mc.net",bot_category="ai_search"}',
        values: constant(25),
      },
    ],
    {
      [WEB_INSIGHTS_AI_BOT_5XX_EXPR]: [
        {
          labels:
            '{__name__="web_insights_ai_bot_error_rate_24h", bot_category="ai_search", host="docs.ts-mc.net", namespace="temporal", pod="infra-worker-new"}',
          value: 0.08,
        },
      ],
    },
  );
});

test("WebInsightsPsiScoreLow fires only for performance or seo < 70 on the newest pod", async () => {
  await evaluate(
    [
      ...freshSourceTimestamps("infra-worker-old", 100),
      ...freshSourceTimestamps("infra-worker-new", 200),
      {
        series:
          'web_insights_psi_score{namespace="temporal",pod="infra-worker-old",site="sjer.red",category="performance"}',
        values: constant(55),
      },
      {
        series:
          'web_insights_psi_score{namespace="temporal",pod="infra-worker-new",site="sjer.red",category="performance"}',
        values: constant(94),
      },
      {
        series:
          'web_insights_psi_score{namespace="temporal",pod="infra-worker-new",site="sjer.red",category="accessibility"}',
        values: constant(60),
      },
      {
        series:
          'web_insights_psi_score{namespace="temporal",pod="infra-worker-new",site="ts-mc.net",category="seo"}',
        values: constant(64),
      },
    ],
    {
      [WEB_INSIGHTS_PSI_SCORE_LOW_EXPR]: [
        {
          labels:
            '{__name__="web_insights_psi_score", category="seo", namespace="temporal", pod="infra-worker-new", site="ts-mc.net"}',
          value: 64,
        },
      ],
    },
  );
});

test("WebInsightsMonitorStale fires per stale or missing source and stays quiet when all 4 are fresh", async () => {
  // All 4 fresh -> quiet
  await evaluate(freshSourceTimestamps("infra-worker-0", 100), {
    [WEB_INSIGHTS_MONITOR_STALE_EXPR]: [],
  });

  // psi stale (>36h at eval t=300s), bing missing -> both fire with their source label
  await evaluate(
    [
      {
        series:
          'web_insights_last_run_timestamp_seconds{namespace="temporal",pod="infra-worker-0",source="gsc"}',
        values: constant(100),
      },
      {
        series:
          'web_insights_last_run_timestamp_seconds{namespace="temporal",pod="infra-worker-0",source="cloudflare"}',
        values: constant(100),
      },
      {
        series:
          'web_insights_last_run_timestamp_seconds{namespace="temporal",pod="infra-worker-0",source="psi"}',
        values: constant(-140_000),
      },
    ],
    {
      [WEB_INSIGHTS_MONITOR_STALE_EXPR]: [
        { labels: '{source="psi"}', value: 140_300 },
        { labels: '{source="bing"}', value: 1 },
      ],
    },
  );
});
