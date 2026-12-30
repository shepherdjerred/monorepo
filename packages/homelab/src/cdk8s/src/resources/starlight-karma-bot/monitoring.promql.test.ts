import { test } from "vitest";
import { expectPromtoolCheckAndTestPass } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/platform/promtool-fixture.ts";
import { getStarlightKarmaBotRuleGroups } from "./monitoring.ts";

function unescapeHelm(value: string) {
  return value.replaceAll('{{ "{{" }}', "{{").replaceAll('{{ "}}" }}', "}}");
}

function renderedRules(annotations: boolean) {
  return {
    groups: getStarlightKarmaBotRuleGroups().map((group) => ({
      name: group.name,
      rules: (group.rules ?? []).map((rule) => ({
        alert: rule.alert,
        expr: rule.expr.value,
        for: rule.for,
        labels: rule.labels,
        ...(annotations && rule.annotations !== undefined
          ? {
              annotations: Object.fromEntries(
                Object.entries(rule.annotations).map(([key, value]) => [
                  key,
                  unescapeHelm(value),
                ]),
              ),
            }
          : {}),
      })),
    })),
  };
}

test("Starlight Karma Bot alert rules scope firing alerts by environment label", async () => {
  await expectPromtoolCheckAndTestPass({
    prefix: "starlight-karma-bot-promql-",
    templatedRules: renderedRules(true),
    testRules: renderedRules(false),
    tests: [
      {
        name: "beta unavailable fires StarlightKarmaBotDown for beta only",
        interval: "1m",
        input_series: [
          {
            series:
              'kube_deployment_status_replicas_available{namespace="starlight-karma-bot-beta",deployment="starlight-karma-bot-beta-starlight-karma-bot-backend"}',
            values: "0x10",
          },
          {
            series:
              'kube_deployment_status_replicas_available{namespace="starlight-karma-bot-prod",deployment="starlight-karma-bot-prod-starlight-karma-bot-backend"}',
            values: "1x10",
          },
          {
            series:
              'up{namespace="starlight-karma-bot-beta",service="starlight-karma-bot-metrics"}',
            values: "1x10",
          },
          {
            series:
              'up{namespace="starlight-karma-bot-prod",service="starlight-karma-bot-metrics"}',
            values: "1x10",
          },
        ],
        alert_rule_test: [
          {
            alertname: "StarlightKarmaBotDown",
            eval_time: "2m",
            exp_alerts: [],
          },
          {
            alertname: "StarlightKarmaBotDown",
            eval_time: "5m",
            exp_alerts: [
              {
                exp_labels: {
                  severity: "critical",
                  environment: "beta",
                  namespace: "starlight-karma-bot-beta",
                  deployment:
                    "starlight-karma-bot-beta-starlight-karma-bot-backend",
                },
              },
            ],
          },
        ],
      },
      {
        name: "prod crash loop fires StarlightKarmaBotCrashLooping for prod only",
        interval: "1m",
        input_series: [
          {
            series:
              'kube_deployment_status_replicas_available{namespace="starlight-karma-bot-beta",deployment="starlight-karma-bot-beta-starlight-karma-bot-backend"}',
            values: "1x10",
          },
          {
            series:
              'kube_deployment_status_replicas_available{namespace="starlight-karma-bot-prod",deployment="starlight-karma-bot-prod-starlight-karma-bot-backend"}',
            values: "1x10",
          },
          {
            series:
              'kube_pod_container_status_restarts_total{namespace="starlight-karma-bot-prod",pod="bot-0",container="main"}',
            values: "0 1 2x8",
          },
          {
            series:
              'up{namespace="starlight-karma-bot-beta",service="starlight-karma-bot-metrics"}',
            values: "1x10",
          },
          {
            series:
              'up{namespace="starlight-karma-bot-prod",service="starlight-karma-bot-metrics"}',
            values: "1x10",
          },
        ],
        alert_rule_test: [
          {
            alertname: "StarlightKarmaBotCrashLooping",
            eval_time: "5m",
            exp_alerts: [
              {
                exp_labels: {
                  severity: "warning",
                  environment: "prod",
                },
              },
            ],
          },
        ],
      },
      {
        name: "metrics scrape failure fires StarlightKarmaBotMetricsDown for affected stage",
        interval: "1m",
        input_series: [
          {
            series:
              'kube_deployment_status_replicas_available{namespace="starlight-karma-bot-beta",deployment="starlight-karma-bot-beta-starlight-karma-bot-backend"}',
            values: "1x10",
          },
          {
            series:
              'kube_deployment_status_replicas_available{namespace="starlight-karma-bot-prod",deployment="starlight-karma-bot-prod-starlight-karma-bot-backend"}',
            values: "1x10",
          },
          {
            series:
              'up{namespace="starlight-karma-bot-beta",service="starlight-karma-bot-metrics"}',
            values: "1x10",
          },
          {
            series:
              'up{namespace="starlight-karma-bot-prod",service="starlight-karma-bot-metrics"}',
            values: "0x10",
          },
        ],
        alert_rule_test: [
          {
            alertname: "StarlightKarmaBotMetricsDown",
            eval_time: "5m",
            exp_alerts: [
              {
                exp_labels: {
                  severity: "warning",
                  environment: "prod",
                },
              },
            ],
          },
        ],
      },
    ],
  });
});
