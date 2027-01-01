import type { PrometheusRuleSpecGroups } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { PrometheusRuleSpecGroupsRulesExpr } from "@shepherdjerred/homelab/cdk8s/generated/imports/monitoring.coreos.com";
import { escapePrometheusTemplate } from "@shepherdjerred/homelab/cdk8s/src/resources/monitoring/monitoring/rules/shared.ts";

/**
 * Riot answering "too many requests" on one host.
 *
 * The other Riot alerts miss these. The error-rate rules count only calls that
 * failed for good, and nearly every 429 is retried. The rate-limit rules look
 * at how full Scout's windows are, and Riot also sends 429s when they are
 * nearly empty.
 *
 * 100 an hour is the stop value of the finished-games check limit (AI-2874).
 * The worst hour in the 28 days before the rule was added was 90.
 */
export function getScoutRiot429RuleGroup(): PrometheusRuleSpecGroups {
  return {
    name: "scout-riot-429",
    rules: [
      {
        alert: "ScoutRiotApi429sHigh",
        annotations: {
          summary: "Riot is refusing Scout calls with 429s",
          description: escapePrometheusTemplate(
            "Scout {{ $labels.environment }} got {{ $value | humanize }} 429s from Riot host {{ $labels.route }} in the last hour. Each one can hold Scout's calls to that host and delay posts. If scout-finished-games-checks-per-minute is above 50 in Flags (https://flags.tailnet-1a49.ts.net, deployment scout/{{ $labels.environment }}), set it back to 50; Scout picks it up within about 5 minutes, with no release. If it is already 50, check Riot API status and which priority gets the 429s on the Scout dashboard.",
          ),
          runbook_url:
            "https://github.com/shepherdjerred/monorepo/blob/main/packages/scout-for-lol/packages/backend/README.md#how-many-accounts-a-finished-games-pass-checks",
        },
        expr: PrometheusRuleSpecGroupsRulesExpr.fromString(
          "sum by (environment, route) (increase(riot_api_429_total[1h])) > 100",
        ),
        for: "5m",
        labels: { severity: "warning" },
      },
    ],
  };
}
