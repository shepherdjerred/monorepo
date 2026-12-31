import { expect, test } from "vitest";
import { getFinanceRuleGroups } from "./finance.ts";
import { expectPromtoolFixturePass } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/platform/promtool-fixture.ts";

function expression(alert: string): string {
  const value = getFinanceRuleGroups()
    .flatMap((group) => group.rules ?? [])
    .find((rule) => rule.alert === alert)?.expr.value;
  if (typeof value !== "string") throw new TypeError(`Missing ${alert}`);
  return value;
}

test("alerts only on the sources that are down", async () => {
  const needsLogin = expression("FinanceSourceNeedsLogin");
  const outOfDate = expression("FinanceSourceOutOfDate");
  const missing = expression("FinanceSourceStatusMissing");
  expect(needsLogin).not.toBe(outOfDate);

  await expectPromtoolFixturePass({
    evaluation_interval: "1m",
    tests: [
      {
        interval: "1m",
        input_series: [
          {
            series:
              'finance_source_status{provider="snaptrade",source="Example Brokerage",status="needs_login"}',
            values: "1+0x10",
          },
          {
            series:
              'finance_source_status{provider="simplefin",source="Example Bank",status="connected"}',
            values: "1+0x10",
          },
          {
            series:
              'finance_source_status{provider="walletfeed",source="WalletFeed",status="stale"}',
            values: "1+0x10",
          },
        ],
        promql_expr_test: [
          {
            expr: `count(${needsLogin})`,
            eval_time: "5m",
            exp_samples: [{ labels: "{}", value: 1 }],
          },
          {
            expr: `count(${outOfDate})`,
            eval_time: "5m",
            exp_samples: [{ labels: "{}", value: 1 }],
          },
          { expr: missing, eval_time: "5m", exp_samples: [] },
        ],
      },
      {
        interval: "1m",
        input_series: [],
        promql_expr_test: [
          {
            expr: missing,
            eval_time: "5m",
            exp_samples: [{ labels: "{}", value: 1 }],
          },
        ],
      },
    ],
  });
});
