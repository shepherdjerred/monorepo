import { test } from "vitest";
import {
  alertExpression,
  expectPromqlAtHour,
  podGauge,
} from "./platform/promtool-fixture.ts";
import { getLlmRuleGroups } from "./llm.ts";

test("a project over its cap keeps alerting while its billing worker is replaced", async () => {
  const expr = alertExpression(
    getLlmRuleGroups().flatMap((group) => group.rules ?? []),
    "LlmBilledProjectCapExceeded",
  );
  const labels =
    'pod="billing-0",provider="openai",account_id="p1",account="Temporal"';
  const series = [
    podGauge(
      `llm_billed_cost_usd{${labels},account_status="active",window="mtd"}`,
      62.82,
      0,
      1,
    ),
    podGauge(
      `llm_billed_project_cap_usd{${labels},cap_status="api-managed"}`,
      60,
      0,
      1,
    ),
  ];
  // The pod is replaced at 1h. Two hourly runs later the value is unknown, and
  // LlmBilledReconciliationStale takes over.
  await expectPromqlAtHour(expr, 2, series, [
    {
      labels: '{account="Temporal", account_id="p1", provider="openai"}',
      value: 62.82,
    },
  ]);
  await expectPromqlAtHour(expr, 4, series, []);
});
