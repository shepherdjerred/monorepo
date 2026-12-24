import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

const BILLING_WORKER =
  'namespace="temporal",container="temporal-billing-worker"';
const ANTI_CAPTCHA_LABELS = `${BILLING_WORKER},provider="anticaptcha"`;
const AIRVPN_LABELS = `${BILLING_WORKER},provider="airvpn"`;
const EXTERNAL_ACCOUNT_STALE_SECONDS = 12 * 3600;

/**
 * The worker holds each freshness gauge in memory and polls every 6 hours, so
 * a rollout drops the series until the next poll. Look back over the whole
 * staleness window: only a missing successful poll is stale, not a new pod.
 */
function staleExpression(metric: string, labels: string): string {
  const window = `${metric}{${labels}}[${String(EXTERNAL_ACCOUNT_STALE_SECONDS)}s]`;
  return `(time() - max(max_over_time(${window})) > ${String(EXTERNAL_ACCOUNT_STALE_SECONDS)}) or absent_over_time(${window})`;
}

export const ANTI_CAPTCHA_BALANCE_WARNING_USD = 5;
export const ANTI_CAPTCHA_BALANCE_CRITICAL_USD = 1;
export const AIRVPN_EXPIRY_WARNING_DAYS = 30;
export const AIRVPN_EXPIRY_CRITICAL_DAYS = 7;

export const ANTI_CAPTCHA_BALANCE_LOW_EXPR = `anticaptcha_balance_usd{${ANTI_CAPTCHA_LABELS}} < ${String(ANTI_CAPTCHA_BALANCE_WARNING_USD)} and anticaptcha_balance_usd{${ANTI_CAPTCHA_LABELS}} >= ${String(ANTI_CAPTCHA_BALANCE_CRITICAL_USD)}`;
export const ANTI_CAPTCHA_BALANCE_CRITICAL_EXPR = `anticaptcha_balance_usd{${ANTI_CAPTCHA_LABELS}} < ${String(ANTI_CAPTCHA_BALANCE_CRITICAL_USD)}`;
export const ANTI_CAPTCHA_BALANCE_STALE_EXPR = staleExpression(
  "anticaptcha_balance_last_success_timestamp_seconds",
  ANTI_CAPTCHA_LABELS,
);
export const ANTI_CAPTCHA_ALLOWANCE_EXHAUSTED_EXPR =
  'sum(increase(anticaptcha_solve_attempts_total{namespace="temporal",outcome="allowance_exhausted"}[1h])) > 0';
export const ANTI_CAPTCHA_SOLVE_FAILURES_EXPR =
  'sum(increase(anticaptcha_solve_attempts_total{namespace="temporal",outcome=~"create_failed|solve_failed|timeout|http_error"}[1h])) >= 2';

export const AIRVPN_EXPIRY_WARNING_EXPR = `(airvpn_subscription_expiry_timestamp_seconds{${AIRVPN_LABELS}} - time()) < ${String(AIRVPN_EXPIRY_WARNING_DAYS)} * 86400 and (airvpn_subscription_expiry_timestamp_seconds{${AIRVPN_LABELS}} - time()) >= ${String(AIRVPN_EXPIRY_CRITICAL_DAYS)} * 86400`;
export const AIRVPN_EXPIRY_CRITICAL_EXPR = `(airvpn_subscription_expiry_timestamp_seconds{${AIRVPN_LABELS}} - time()) < ${String(AIRVPN_EXPIRY_CRITICAL_DAYS)} * 86400`;
export const AIRVPN_NOT_PREMIUM_EXPR = `airvpn_subscription_premium{${AIRVPN_LABELS}} == 0`;
export const AIRVPN_ACCOUNT_STALE_EXPR = staleExpression(
  "airvpn_account_last_success_timestamp_seconds",
  AIRVPN_LABELS,
);
export const AIRVPN_TUNNEL_UNHEALTHY_EXPR =
  'kube_pod_container_status_ready{namespace="media",container="gluetun"} == 0';
export const AIRVPN_TUNNEL_RESTARTING_EXPR =
  'sum(increase(kube_pod_container_status_restarts_total{namespace="media",container="gluetun"}[1h])) >= 3';

export function getExternalAccountRuleGroups(): PrometheusRuleSpecGroups[] {
  return [
    {
      name: "anticaptcha.rules",
      interval: "1m",
      rules: [
        {
          alert: "AntiCaptchaBalanceLow",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            ANTI_CAPTCHA_BALANCE_LOW_EXPR,
          ),
          for: "15m",
          labels: {
            severity: "warning",
            category: "billing",
          },
          annotations: {
            summary: "Anti-Captcha account balance is below $5",
            description: escapePrometheusTemplate(
              'The prepaid Anti-Captcha balance is ${{ $value | printf "%.2f" }} (below the $5 warning threshold). Top up funds at https://anti-captcha.com before promotion and subtitle CAPTCHA solves fail.',
            ),
          },
        },
        {
          alert: "AntiCaptchaBalanceCritical",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            ANTI_CAPTCHA_BALANCE_CRITICAL_EXPR,
          ),
          for: "15m",
          labels: {
            severity: "critical",
            category: "billing",
          },
          annotations: {
            summary: "Anti-Captcha account balance is critically low",
            description: escapePrometheusTemplate(
              'The prepaid Anti-Captcha balance is ${{ $value | printf "%.2f" }} (below the $1 critical threshold). Top up funds at https://anti-captcha.com immediately to prevent CAPTCHA solve outages.',
            ),
          },
        },
        {
          alert: "AntiCaptchaBalanceCheckStale",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            ANTI_CAPTCHA_BALANCE_STALE_EXPR,
          ),
          for: "1h",
          labels: {
            severity: "warning",
            category: "billing",
          },
          annotations: {
            summary: "Anti-Captcha balance check is stale",
            description:
              "No successful Anti-Captcha getBalance poll has been recorded in over 12 hours. Inspect the external-account-monitoring Temporal Schedule and temporal-billing-worker logs in namespace temporal.",
          },
        },
        {
          alert: "AntiCaptchaMonthlyAllowanceExhausted",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            ANTI_CAPTCHA_ALLOWANCE_EXHAUSTED_EXPR,
          ),
          for: "5m",
          labels: {
            severity: "warning",
            category: "billing",
          },
          annotations: {
            summary: "Monthly Anti-Captcha solve allowance is exhausted",
            description:
              "Promotion CAPTCHA solves were rejected because the monthly Anti-Captcha budget cap was reached. Review solver spend in promotion worker logs and adjust the allowance or investigate unexpected CAPTCHA volume.",
          },
        },
        {
          alert: "AntiCaptchaSolveFailures",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            ANTI_CAPTCHA_SOLVE_FAILURES_EXPR,
          ),
          for: "5m",
          labels: {
            severity: "warning",
            category: "external",
          },
          annotations: {
            summary: "Anti-Captcha solve requests are failing",
            description: escapePrometheusTemplate(
              'Observed {{ $value | printf "%.0f" }} failed Anti-Captcha solve attempts in the last hour (create, solve, HTTP, or timeout errors). Check temporal-promotion-worker logs and Anti-Captcha service status.',
            ),
          },
        },
      ],
    },
    {
      name: "airvpn.rules",
      interval: "1m",
      rules: [
        {
          alert: "AirVpnSubscriptionExpiringSoon",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            AIRVPN_EXPIRY_WARNING_EXPR,
          ),
          for: "1h",
          labels: {
            severity: "warning",
            category: "billing",
          },
          annotations: {
            summary: "AirVPN subscription expires within 30 days",
            description: escapePrometheusTemplate(
              "The AirVPN subscription expires in {{ $value | humanizeDuration }}. Renew at https://airvpn.org before the WireGuard tunnel for qBittorrent disconnects.",
            ),
          },
        },
        {
          alert: "AirVpnSubscriptionExpiryCritical",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            AIRVPN_EXPIRY_CRITICAL_EXPR,
          ),
          for: "15m",
          labels: {
            severity: "critical",
            category: "billing",
          },
          annotations: {
            summary: "AirVPN subscription expires within 7 days",
            description: escapePrometheusTemplate(
              "The AirVPN subscription expires in {{ $value | humanizeDuration }} (under 7 days or already expired). Renew at https://airvpn.org immediately to keep qBittorrent VPN connectivity active.",
            ),
          },
        },
        {
          alert: "AirVpnNotPremium",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            AIRVPN_NOT_PREMIUM_EXPR,
          ),
          for: "15m",
          labels: {
            severity: "critical",
            category: "billing",
          },
          annotations: {
            summary: "AirVPN account is no longer premium",
            description:
              "AirVPN userinfo reports premium=false, so WireGuard VPN tunnels will fail to connect. Check subscription billing status at https://airvpn.org immediately.",
          },
        },
        {
          alert: "AirVpnAccountCheckStale",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            AIRVPN_ACCOUNT_STALE_EXPR,
          ),
          for: "1h",
          labels: {
            severity: "warning",
            category: "billing",
          },
          annotations: {
            summary: "AirVPN subscription check is stale",
            description:
              "No successful AirVPN userinfo poll has been recorded in over 12 hours. Inspect the external-account-monitoring Temporal Schedule and temporal-billing-worker logs in namespace temporal.",
          },
        },
        {
          alert: "AirVpnTunnelUnhealthy",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            AIRVPN_TUNNEL_UNHEALTHY_EXPR,
          ),
          for: "5m",
          labels: {
            severity: "warning",
            category: "network",
          },
          annotations: {
            summary: "AirVPN Gluetun tunnel is unhealthy",
            description:
              "The gluetun sidecar container in namespace media has failed its readiness healthcheck for 5 minutes, meaning the AirVPN WireGuard tunnel is down and qBittorrent traffic is blocked. Inspect gluetun logs and AirVPN server status.",
          },
        },
        {
          alert: "AirVpnTunnelRestarting",
          expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
            AIRVPN_TUNNEL_RESTARTING_EXPR,
          ),
          for: "5m",
          labels: {
            severity: "warning",
            category: "network",
          },
          annotations: {
            summary: "AirVPN Gluetun container is restarting repeatedly",
            description: escapePrometheusTemplate(
              'The gluetun container in namespace media restarted {{ $value | printf "%.0f" }} times in the last hour. Check gluetun logs, AirVPN WireGuard credentials, and upstream server reachability.',
            ),
          },
        },
      ],
    },
  ];
}
