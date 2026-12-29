import { expect, test } from "vitest";
import {
  alertExpression,
  expectPromtoolFixturePass,
} from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/platform/promtool-fixture.ts";
import { getPinterestAdsRuleGroups } from "./pinterest-ads.ts";

test("uses the latest accepted Pinterest observation until 36 hours old", async () => {
  const rules = getPinterestAdsRuleGroups().flatMap(
    (group) => group.rules ?? [],
  );
  const spend = rules.find(
    (rule) => rule.record === "pinterest_ads_spend_usd_30d",
  )?.expr.value;
  expect(typeof spend).toBe("string");
  const stale = alertExpression(rules, "PinterestAdsSyncStale");
  const account = 'ad_account_id="example"';
  const infra = 'namespace="temporal",container="temporal-infra-worker"';
  const old = `${account},${infra},pod="infra-old"`;
  const latest = `${account},${infra},pod="infra-latest"`;
  await expectPromtoolFixturePass({
    evaluation_interval: "1h",
    tests: [
      {
        interval: "1h",
        input_series: [
          {
            series: `temporal_analytics_pinterest_spend_usd_30d{${old}}`,
            values: "100 100 100 stale",
          },
          {
            series: `temporal_analytics_pinterest_spend_usd_30d{${latest}}`,
            values: "_ 0 stale",
          },
          {
            series: `temporal_analytics_pinterest_last_success_timestamp_seconds{${old}}`,
            values: "0 0 0 stale",
          },
          {
            series: `temporal_analytics_pinterest_last_success_timestamp_seconds{${latest}}`,
            values: "_ 3600 stale",
          },
        ],
        promql_expr_test: [
          {
            expr: spend,
            eval_time: "2h",
            exp_samples: [{ labels: `{${account}}`, value: 0 }],
          },
          { expr: stale, eval_time: "36h", exp_samples: [] },
          { expr: spend, eval_time: "37h", exp_samples: [] },
          {
            expr: stale,
            eval_time: "37h",
            exp_samples: [{ labels: `{${account}}`, value: 129_600 }],
          },
        ],
      },
      {
        interval: "1h",
        input_series: [],
        promql_expr_test: [
          {
            expr: stale,
            eval_time: "0h",
            exp_samples: [{ labels: "{}", value: 1 }],
          },
        ],
      },
    ],
  });
});
