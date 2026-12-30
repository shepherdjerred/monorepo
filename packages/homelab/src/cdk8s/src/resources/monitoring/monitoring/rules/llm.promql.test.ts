import { test } from "vitest";
import {
  alertExpression,
  expectPromqlAt5m,
  expectPromqlAtHour,
  podGauge,
} from "./platform/promtool-fixture.ts";
import { getLlmRuleGroups } from "./llm.ts";

const allLlmRules = () =>
  getLlmRuleGroups().flatMap((group) => group.rules ?? []);

const capExceeded = () =>
  alertExpression(allLlmRules(), "LlmBilledProjectCapExceeded");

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

test("gateway early-warning alerts fire on soft-limit increases and 75%/90% utilization tiers", async () => {
  const rules = allLlmRules();
  const softLimitExpr = alertExpression(
    rules,
    "LlmGatewayBudgetSoftLimitExceeded",
  );
  const utilHighExpr = alertExpression(
    rules,
    "LlmGatewayBudgetUtilizationHigh",
  );
  const utilCriticalExpr = alertExpression(
    rules,
    "LlmGatewayBudgetUtilizationCritical",
  );

  await expectPromqlAt5m(
    [
      {
        series:
          'gateway_budget_soft_limit_exceeded_total{pod="gw-0",provider="openai",caller="orange",scope="provider",period="daily"}',
        values: "0 0 1 2 3 4",
      },
      {
        series:
          'gateway_budget_soft_limit_exceeded_total{pod="gw-0",provider="anthropic",caller="scout",scope="virtual_key",period="monthly"}',
        values: "2 2 2 2 2 2",
      },
      {
        series:
          'gateway_budget_utilization_ratio{pod="gw-0",scope="provider",target="groq",period="daily"}',
        values: "0.74x6",
      },
      {
        series:
          'gateway_budget_utilization_ratio{pod="gw-0",scope="provider",target="openai",period="daily"}',
        values: "0.80x6",
      },
      {
        series:
          'gateway_budget_utilization_ratio{pod="gw-0",scope="virtual_key",target="orange",period="monthly"}',
        values: "0.95x6",
      },
      {
        series:
          'gateway_budget_utilization_ratio{pod="gw-0",scope="global",target="all",period="daily"}',
        values: "1.05x6",
      },
    ],
    {
      [softLimitExpr]: [
        {
          labels:
            '{caller="orange", period="daily", provider="openai", scope="provider"}',
          value: 4,
        },
      ],
      [utilHighExpr]: [
        {
          labels: '{period="daily", scope="provider", target="openai"}',
          value: 0.8,
        },
      ],
      [utilCriticalExpr]: [
        {
          labels: '{period="monthly", scope="virtual_key", target="orange"}',
          value: 0.95,
        },
        {
          labels: '{period="daily", scope="global", target="all"}',
          value: 1.05,
        },
      ],
    },
  );
});
