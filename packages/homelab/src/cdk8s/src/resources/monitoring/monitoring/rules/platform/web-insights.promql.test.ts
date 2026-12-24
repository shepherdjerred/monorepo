import { test } from "vitest";
import {
  expectPromqlAtHour,
  expectWarningRules,
  podGauge,
} from "./promtool-fixture.ts";
import {
  getWebInsightsRuleGroups,
  WEB_INSIGHTS_AI_BOT_5XX_EXPR,
  WEB_INSIGHTS_MONITOR_STALE_EXPR,
  WEB_INSIGHTS_PSI_SCORE_LOW_EXPR,
} from "./web-insights.ts";

const SOURCES = ["gsc", "bing", "cloudflare", "psi"] as const;

/** One daily run on its own pod, which a rollout replaces two hours later. */
function run(
  hour: number,
  gauges: Readonly<Record<string, number>>,
  sources: readonly string[] = SOURCES,
) {
  const pod = `namespace="temporal",pod="infra-worker-${String(hour)}"`;
  return [
    ...sources.map((source) =>
      podGauge(
        `web_insights_last_run_timestamp_seconds{${pod},source="${source}"}`,
        hour * 3600,
        hour,
        2,
      ),
    ),
    ...Object.entries(gauges).map(([series, value]) =>
      podGauge(series.replace("{", `{${pod},`), value, hour, 2),
    ),
  ];
}

const psi = (site: string, category: string) =>
  `web_insights_psi_score{site="${site}",category="${category}"}`;
const botRate = (host: string, category = "ai_search") =>
  `web_insights_ai_bot_error_rate_24h{host="${host}",bot_category="${category}"}`;
const botRequests = (host: string, category = "ai_search") =>
  `web_insights_ai_bot_requests_24h{host="${host}",bot_category="${category}"}`;

const psiRun = (hour: number, recovering: number) =>
  run(hour, {
    [psi("ts-mc.net", "seo")]: 64,
    [psi("ts-mc.net", "accessibility")]: 60,
    [psi("sjer.red", "performance")]: recovering,
  });

const botRun = (hour: number, quietHostRequests: number, flakyRate: number) =>
  run(hour, {
    [botRate("docs.ts-mc.net")]: 0.08,
    [botRequests("docs.ts-mc.net")]: 25,
    // Enough errors, but one of the days has too few requests to judge.
    [botRate("ts-mc.net")]: 0.2,
    [botRequests("ts-mc.net")]: quietHostRequests,
    // Errors on one day only.
    [botRate("sjer.red")]: flakyRate,
    [botRequests("sjer.red")]: 50,
    // Training crawlers are out of scope.
    [botRate("scout-for-lol.com", "ai_training")]: 0.5,
    [botRequests("scout-for-lol.com", "ai_training")]: 100,
  });

test("ships annotated alerts wired to the exported PromQL expressions", () => {
  // A hold longer than a pod's lifetime would be reset by every rollout.
  expectWarningRules(getWebInsightsRuleGroups(), "1h", {
    WebInsightsAiBot5xxRateHigh: WEB_INSIGHTS_AI_BOT_5XX_EXPR,
    WebInsightsPsiScoreLow: WEB_INSIGHTS_PSI_SCORE_LOW_EXPR,
    WebInsightsMonitorStale: WEB_INSIGHTS_MONITOR_STALE_EXPR,
  });
});

test("WebInsightsPsiScoreLow needs a low performance or seo score on both daily runs", async () => {
  await expectPromqlAtHour(
    WEB_INSIGHTS_PSI_SCORE_LOW_EXPR,
    30,
    [...psiRun(0, 55), ...psiRun(24, 94)],
    [{ labels: '{category="seo", site="ts-mc.net"}', value: 64 }],
  );
  await expectPromqlAtHour(
    WEB_INSIGHTS_PSI_SCORE_LOW_EXPR,
    30,
    psiRun(24, 55),
    [],
  );
});

test("WebInsightsAiBot5xxRateHigh needs errors and enough requests on both daily runs", async () => {
  await expectPromqlAtHour(
    WEB_INSIGHTS_AI_BOT_5XX_EXPR,
    30,
    [...botRun(0, 5, 0.01), ...botRun(24, 40, 0.3)],
    [
      {
        labels: '{bot_category="ai_search", host="docs.ts-mc.net"}',
        value: 0.08,
      },
    ],
  );
});

test("WebInsightsMonitorStale ignores rollouts and names each stale or missing source", async () => {
  await expectPromqlAtHour(WEB_INSIGHTS_MONITOR_STALE_EXPR, 30, run(0, {}), []);
  await expectPromqlAtHour(
    WEB_INSIGHTS_MONITOR_STALE_EXPR,
    40,
    [...run(0, {}, ["psi"]), ...run(24, {}, ["gsc", "cloudflare"])],
    [
      { labels: '{source="psi"}', value: 40 * 3600 },
      { labels: '{source="bing"}', value: 1 },
    ],
  );
});
