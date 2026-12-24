import { test } from "vitest";
import {
  alertExpression,
  expectPromqlAtHour,
  podGauge,
} from "./platform/promtool-fixture.ts";
import { getLlmRuleGroups } from "./llm.ts";

const capExceeded = () =>
  alertExpression(
    getLlmRuleGroups().flatMap((group) => group.rules ?? []),
    "LlmBilledProjectCapExceeded",
  );

/** One capped project, $2.82 over its $60 cap, whose pod is replaced at 1h. */
function overCapProject(weeklySpendUsd: number) {
  const labels =
    'pod="billing-0",provider="openai",account_id="p1",account="Temporal"';
  const cost = (window: string, value: number) =>
    podGauge(
      `llm_billed_cost_usd{${labels},account_status="active",window="${window}"}`,
      value,
      0,
      1,
    );
  return [
    cost("mtd", 62.82),
    cost("7d", weeklySpendUsd),
    podGauge(
      `llm_billed_project_cap_usd{${labels},cap_status="api-managed"}`,
      60,
      0,
      1,
    ),
  ];
}

test("a project over its cap keeps alerting while its billing worker is replaced", async () => {
  const series = overCapProject(20);
  // Two hourly runs after the rollout the value is unknown, and
  // LlmBilledReconciliationStale takes over.
  await expectPromqlAtHour(capExceeded(), 2, series, [
    {
      labels: '{account="Temporal", account_id="p1", provider="openai"}',
      value: 62.82,
    },
  ]);
  await expectPromqlAtHour(capExceeded(), 4, series, []);
});

test("a retired project over its cap does not alert", async () => {
  await expectPromqlAtHour(capExceeded(), 1, overCapProject(0), []);
});
