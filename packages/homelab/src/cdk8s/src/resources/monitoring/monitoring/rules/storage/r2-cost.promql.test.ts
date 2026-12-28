import { expect, test } from "vitest";
import {
  alertExpression,
  evaluatePromqlAt5m,
  expectPromqlAtHour,
  podGauge,
} from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/platform/promtool-fixture.ts";
import { getR2CostRuleGroups } from "./r2-cost.ts";

function recordingExpression(record: string): string {
  const expression = getR2CostRuleGroups()
    .flatMap((group) => group.rules ?? [])
    .find((rule) => rule.record === record)?.expr.value;
  if (typeof expression !== "string") {
    throw new TypeError(`Missing ${record} rule`);
  }
  return expression;
}

test("keeps a fresh zero through worker replacement without falling back to an older value", async () => {
  const older = 'instance="old",job="infra",provider="cloudflare_r2"';
  const newer = 'instance="new",job="infra",provider="cloudflare_r2"';
  const series = [
    podGauge(`cloudflare_r2_last_success_timestamp_seconds{${older}}`, 0, 0, 7),
    podGauge(`cloudflare_r2_estimated_monthly_cost_usd{${older}}`, 15, 0, 7),
    podGauge(
      `cloudflare_r2_last_success_timestamp_seconds{${newer}}`,
      21_600,
      6,
      1,
    ),
    podGauge(`cloudflare_r2_estimated_monthly_cost_usd{${newer}}`, 0, 6, 1),
  ];
  const expression = recordingExpression("r2:estimated_monthly_cost_usd");
  await expectPromqlAtHour(expression, 8, series, [
    { labels: '{provider="cloudflare_r2"}', value: 0 },
  ]);
  await expectPromqlAtHour(expression, 19, series, []);
});

test("alerts on missing collection or a cost above the threshold independently", async () => {
  const rules = getR2CostRuleGroups().flatMap((group) => group.rules ?? []);
  const stale = alertExpression(rules, "R2UsageMetricsStale");
  const expensive = alertExpression(rules, "R2EstimatedMonthlyCostHigh");
  await expect(
    evaluatePromqlAt5m([], {
      [stale]: [{ labels: "{}", value: 1 }],
      [expensive]: [],
    }),
  ).resolves.toBeUndefined();
  await expect(
    evaluatePromqlAt5m(
      [
        {
          series:
            'r2:usage_last_success_timestamp_seconds{provider="cloudflare_r2"}',
          values: "0+60x5",
        },
        {
          series: 'r2:estimated_monthly_cost_usd{provider="cloudflare_r2"}',
          values: "11+0x5",
        },
      ],
      {
        [stale]: [],
        [expensive]: [
          {
            labels:
              '{__name__="r2:estimated_monthly_cost_usd", provider="cloudflare_r2"}',
            value: 11,
          },
        ],
      },
    ),
  ).resolves.toBeUndefined();
});
