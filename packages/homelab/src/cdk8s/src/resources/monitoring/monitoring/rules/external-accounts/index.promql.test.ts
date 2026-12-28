import { expect, test } from "vitest";
import {
  alertExpression,
  expectPromtoolFixturePass,
  runPromtoolFixture,
} from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/platform/promtool-fixture.ts";
import {
  AIRVPN_ACCOUNT_STALE_EXPR,
  AIRVPN_EXPIRY_CRITICAL_EXPR,
  AIRVPN_EXPIRY_WARNING_EXPR,
  AIRVPN_NOT_PREMIUM_EXPR,
  AIRVPN_TUNNEL_RESTARTING_EXPR,
  AIRVPN_TUNNEL_UNHEALTHY_EXPR,
  ANTI_CAPTCHA_ALLOWANCE_EXHAUSTED_EXPR,
  ANTI_CAPTCHA_BALANCE_CRITICAL_EXPR,
  ANTI_CAPTCHA_BALANCE_LOW_EXPR,
  ANTI_CAPTCHA_BALANCE_STALE_EXPR,
  ANTI_CAPTCHA_SOLVE_FAILURES_EXPR,
  getExternalAccountRuleGroups,
} from "./index.ts";

const ANTI_CAPTCHA_LABELS =
  'namespace="temporal",container="temporal-billing-worker",provider="anticaptcha"';
const AIRVPN_LABELS =
  'namespace="temporal",container="temporal-billing-worker",provider="airvpn"';
const DAY = 86_400;

test("exports every Anti-Captcha and AirVPN alert rule", () => {
  const rules = getExternalAccountRuleGroups().flatMap(
    (group) => group.rules ?? [],
  );
  expect(rules.flatMap((rule) => rule.alert ?? [])).toEqual([
    "AntiCaptchaBalanceLow",
    "AntiCaptchaBalanceCritical",
    "AntiCaptchaBalanceCheckStale",
    "AntiCaptchaMonthlyAllowanceExhausted",
    "AntiCaptchaSolveFailures",
    "AirVpnSubscriptionExpiringSoon",
    "AirVpnSubscriptionExpiryCritical",
    "AirVpnNotPremium",
    "AirVpnAccountCheckStale",
    "AirVpnTunnelUnhealthy",
    "AirVpnTunnelRestarting",
  ]);
  expect(rules.flatMap((rule) => rule.record ?? [])).toEqual([
    "external_account:anticaptcha_balance_usd",
    "external_account:airvpn_subscription_expiry_timestamp_seconds",
    "external_account:airvpn_subscription_premium",
    "external_account:promotion_solver_reserved_usd",
    "external_account:promotion_solver_allowance_usd",
    "external_account:last_success_timestamp_seconds",
  ]);
  expect(alertExpression(rules, "AntiCaptchaBalanceLow")).toBe(
    ANTI_CAPTCHA_BALANCE_LOW_EXPR,
  );
  expect(alertExpression(rules, "AirVpnSubscriptionExpiryCritical")).toBe(
    AIRVPN_EXPIRY_CRITICAL_EXPR,
  );
});

test("does not carry a promotion ledger snapshot into the next UTC month", async () => {
  const expr = getExternalAccountRuleGroups()
    .flatMap((group) => group.rules ?? [])
    .find(
      (rule) =>
        rule.record === "external_account:promotion_solver_reserved_usd",
    )?.expr.value;
  if (typeof expr !== "string")
    throw new TypeError("Missing promotion reservation rule");
  const labels =
    'namespace="temporal",container="temporal-promotion-worker",provider="promotion_solver"';
  const januaryLastMinute = Date.UTC(1970, 0, 31, 23, 59) / 1000;
  const januaryLastHour = "743h59m";
  await expect(
    runPromtoolFixture({
      evaluation_interval: "1m",
      tests: [
        {
          interval: "1m",
          input_series: [
            {
              series: `storm_promotion_solver_reserved_usd{${labels}}`,
              values: "_x44639 2.5 stale",
            },
            {
              series: `storm_promotion_solver_last_success_timestamp_seconds{${labels}}`,
              values: `_x44639 ${String(januaryLastMinute)} stale`,
            },
          ],
          promql_expr_test: [
            {
              expr,
              eval_time: januaryLastHour,
              exp_samples: [
                {
                  labels:
                    '{container="temporal-promotion-worker", namespace="temporal", provider="promotion_solver"}',
                  value: 2.5,
                },
              ],
            },
            { expr, eval_time: "744h", exp_samples: [] },
          ],
        },
      ],
    }),
  ).resolves.toBeUndefined();
});

test("Anti-Captcha balance thresholds separate healthy, warning, and critical", async () => {
  await expect(
    runPromtoolFixture({
      evaluation_interval: "1m",
      tests: [
        {
          interval: "1m",
          input_series: [
            {
              series: `anticaptcha_balance_usd{${ANTI_CAPTCHA_LABELS}}`,
              values: "10 4.5 0.5",
            },
            {
              series: `anticaptcha_balance_last_success_timestamp_seconds{${ANTI_CAPTCHA_LABELS}}`,
              values: "0 60 120",
            },
          ],
          promql_expr_test: [
            {
              expr: ANTI_CAPTCHA_BALANCE_LOW_EXPR,
              eval_time: "0m",
              exp_samples: [],
            },
            {
              expr: ANTI_CAPTCHA_BALANCE_LOW_EXPR,
              eval_time: "1m",
              exp_samples: [
                {
                  labels: `{container="temporal-billing-worker", namespace="temporal", provider="anticaptcha"}`,
                  value: 4.5,
                },
              ],
            },
            {
              expr: ANTI_CAPTCHA_BALANCE_LOW_EXPR,
              eval_time: "2m",
              exp_samples: [],
            },
            {
              expr: ANTI_CAPTCHA_BALANCE_CRITICAL_EXPR,
              eval_time: "1m",
              exp_samples: [],
            },
            {
              expr: ANTI_CAPTCHA_BALANCE_CRITICAL_EXPR,
              eval_time: "2m",
              exp_samples: [
                {
                  labels: `{container="temporal-billing-worker", namespace="temporal", provider="anticaptcha"}`,
                  value: 0.5,
                },
              ],
            },
            {
              expr: ANTI_CAPTCHA_BALANCE_STALE_EXPR,
              eval_time: "2m",
              exp_samples: [],
            },
          ],
        },
      ],
    }),
  ).resolves.toBeUndefined();
});

test("Anti-Captcha runtime failure and allowance expressions fire on breaches", async () => {
  await expect(
    runPromtoolFixture({
      evaluation_interval: "1m",
      tests: [
        {
          interval: "1m",
          input_series: [
            {
              series:
                'anticaptcha_solve_attempts_total{namespace="temporal",outcome="allowance_exhausted"}',
              values: "0 1 1",
            },
            {
              series:
                'anticaptcha_solve_attempts_total{namespace="temporal",outcome="solve_failed"}',
              values: "0 1 2",
            },
          ],
          promql_expr_test: [
            {
              expr: ANTI_CAPTCHA_ALLOWANCE_EXHAUSTED_EXPR,
              eval_time: "2m",
              exp_samples: [{ labels: "{}", value: 1 }],
            },
            {
              expr: ANTI_CAPTCHA_SOLVE_FAILURES_EXPR,
              eval_time: "2m",
              exp_samples: [{ labels: "{}", value: 2 }],
            },
          ],
        },
      ],
    }),
  ).resolves.toBeUndefined();
});

test("keeps the newest observed balance through a pod replacement and stops using it after expiry", async () => {
  await expect(
    runPromtoolFixture({
      evaluation_interval: "1m",
      tests: [
        {
          interval: "1m",
          input_series: [
            {
              series: `anticaptcha_balance_usd{${ANTI_CAPTCHA_LABELS},pod="old"}`,
              values: "25x3 stale",
            },
            {
              series: `anticaptcha_balance_last_success_timestamp_seconds{${ANTI_CAPTCHA_LABELS},pod="old"}`,
              values: "0x3 stale",
            },
            {
              series: `anticaptcha_balance_usd{${ANTI_CAPTCHA_LABELS},pod="new"}`,
              values: "_ 0x2 stale",
            },
            {
              series: `anticaptcha_balance_last_success_timestamp_seconds{${ANTI_CAPTCHA_LABELS},pod="new"}`,
              values: "_ 60x2 stale",
            },
          ],
          promql_expr_test: [
            {
              expr: ANTI_CAPTCHA_BALANCE_CRITICAL_EXPR,
              eval_time: "2m",
              exp_samples: [
                {
                  labels: `{container="temporal-billing-worker", namespace="temporal", provider="anticaptcha"}`,
                  value: 0,
                },
              ],
            },
            {
              expr: ANTI_CAPTCHA_BALANCE_CRITICAL_EXPR,
              eval_time: "6h",
              exp_samples: [
                {
                  labels: `{container="temporal-billing-worker", namespace="temporal", provider="anticaptcha"}`,
                  value: 0,
                },
              ],
            },
            {
              expr: ANTI_CAPTCHA_BALANCE_CRITICAL_EXPR,
              eval_time: "13h",
              exp_samples: [],
            },
          ],
        },
      ],
    }),
  ).resolves.toBeUndefined();
});

test("AirVPN expiry, premium, and Gluetun health expressions fire accurately", async () => {
  await expect(
    runPromtoolFixture({
      evaluation_interval: "1m",
      tests: [
        {
          interval: "1m",
          input_series: [
            {
              series: `airvpn_subscription_expiry_timestamp_seconds{${AIRVPN_LABELS}}`,
              values: `${String(40 * DAY)} ${String(20 * DAY)} ${String(5 * DAY)}`,
            },
            {
              series: `airvpn_subscription_premium{${AIRVPN_LABELS}}`,
              values: "1 1 0",
            },
            {
              series: `airvpn_account_last_success_timestamp_seconds{${AIRVPN_LABELS}}`,
              values: "0 60 120",
            },
            {
              series:
                'kube_pod_init_container_status_ready{namespace="media",container="gluetun"}',
              values: "1 0 0",
            },
            {
              series:
                'kube_pod_init_container_status_restarts_total{namespace="media",container="gluetun"}',
              values: "0 2 3",
            },
          ],
          promql_expr_test: [
            {
              expr: AIRVPN_EXPIRY_WARNING_EXPR,
              eval_time: "0m",
              exp_samples: [],
            },
            {
              expr: AIRVPN_EXPIRY_WARNING_EXPR,
              eval_time: "1m",
              exp_samples: [
                {
                  labels: `{container="temporal-billing-worker", namespace="temporal", provider="airvpn"}`,
                  value: 20 * DAY - 60,
                },
              ],
            },
            {
              expr: AIRVPN_EXPIRY_WARNING_EXPR,
              eval_time: "2m",
              exp_samples: [],
            },
            {
              expr: AIRVPN_EXPIRY_CRITICAL_EXPR,
              eval_time: "2m",
              exp_samples: [
                {
                  labels: `{container="temporal-billing-worker", namespace="temporal", provider="airvpn"}`,
                  value: 5 * DAY - 120,
                },
              ],
            },
            {
              expr: AIRVPN_NOT_PREMIUM_EXPR,
              eval_time: "2m",
              exp_samples: [
                {
                  labels: `{container="temporal-billing-worker", namespace="temporal", provider="airvpn"}`,
                  value: 0,
                },
              ],
            },
            {
              expr: AIRVPN_ACCOUNT_STALE_EXPR,
              eval_time: "2m",
              exp_samples: [],
            },
            {
              expr: AIRVPN_TUNNEL_UNHEALTHY_EXPR,
              eval_time: "1m",
              exp_samples: [
                {
                  labels: `{__name__="kube_pod_init_container_status_ready", container="gluetun", namespace="media"}`,
                  value: 0,
                },
              ],
            },
            {
              expr: AIRVPN_TUNNEL_RESTARTING_EXPR,
              eval_time: "2m",
              exp_samples: [{ labels: "{}", value: 3 }],
            },
          ],
        },
      ],
    }),
  ).resolves.toBeUndefined();
});

test.each([
  {
    name: "Anti-Captcha",
    metric: "anticaptcha_balance_last_success_timestamp_seconds",
    labels: ANTI_CAPTCHA_LABELS,
    provider: "anticaptcha",
    expr: ANTI_CAPTCHA_BALANCE_STALE_EXPR,
  },
  {
    name: "AirVPN",
    metric: "airvpn_account_last_success_timestamp_seconds",
    labels: AIRVPN_LABELS,
    provider: "airvpn",
    expr: AIRVPN_ACCOUNT_STALE_EXPR,
  },
])(
  "$name staleness survives a worker rollout but not 12 hours without a poll",
  async ({ metric, labels, provider, expr }) => {
    const absent = [
      {
        labels: `{container="temporal-billing-worker", namespace="temporal", provider="${provider}"}`,
        value: 1,
      },
    ];
    await expectPromtoolFixturePass({
      evaluation_interval: "1m",
      tests: [
        {
          // The pod that polled at 0m is replaced after 5m and never returns.
          interval: "1m",
          input_series: [
            { series: `${metric}{${labels}}`, values: "0x5 stale" },
          ],
          promql_expr_test: [
            { expr, eval_time: "1h", exp_samples: [] },
            { expr, eval_time: "6h", exp_samples: [] },
            { expr, eval_time: "13h", exp_samples: absent },
          ],
        },
        {
          // The pod stays up while every later poll fails.
          interval: "1m",
          input_series: [{ series: `${metric}{${labels}}`, values: "0x800" }],
          promql_expr_test: [
            { expr, eval_time: "12h", exp_samples: [] },
            {
              expr,
              eval_time: "13h",
              exp_samples: [{ labels: "{}", value: 13 * 3600 }],
            },
          ],
        },
        {
          interval: "1m",
          input_series: [],
          promql_expr_test: [{ expr, eval_time: "1m", exp_samples: absent }],
        },
      ],
    });
  },
);
