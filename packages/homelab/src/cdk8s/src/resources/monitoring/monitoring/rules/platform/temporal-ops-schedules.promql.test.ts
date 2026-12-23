import { $ } from "bun";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { runPromtoolFixture } from "./promtool-fixture.ts";
import { getTemporalRuleGroups } from "./temporal.ts";
import {
  DDNS_SYNC_STALE_EXPR,
  DDNS_UPDATE_FAILING_EXPR,
  GIT_BACKUP_REPO_FAILED_EXPR,
  GIT_BACKUP_STALE_EXPR,
  MONARCH_EXPORT_AUTH_EXPIRED_EXPR,
  MONARCH_EXPORT_STALE_EXPR,
  STORM_REDDIT_OUTREACH_HOLD_EXPR,
  getTemporalOpsScheduleRuleGroups,
} from "./temporal-ops-schedules.ts";

function unescapeHelm(value: string) {
  return value.replaceAll('{{ "{{" }}', "{{").replaceAll('{{ "}}" }}', "}}");
}

function renderStormPromotionGroup(includeAnnotations: boolean) {
  const group = getTemporalOpsScheduleRuleGroups().find(
    (candidate) => candidate.name === "storm-promotion",
  );
  expect(group).toBeDefined();
  return {
    groups: [
      {
        name: "storm-promotion",
        rules: (group?.rules ?? []).map((rule) => ({
          alert: rule.alert,
          expr: rule.expr.value,
          for: rule.for,
          labels: rule.labels,
          ...(includeAnnotations && rule.annotations !== undefined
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
      },
    ],
  };
}

describe("Temporal DDNS, Git-Backup, and Storm promotion alert rules", () => {
  test("wires DdnsSyncStale, DdnsUpdateFailing, GitBackupStale, GitBackupRepoFailed, and StormRedditOutreachAccountHold into Temporal rule groups", () => {
    const groups = getTemporalRuleGroups();
    const alertNames = groups.flatMap((group) =>
      (group.rules ?? []).map((rule) => rule.alert),
    );
    expect(alertNames).toContain("DdnsSyncStale");
    expect(alertNames).toContain("DdnsUpdateFailing");
    expect(alertNames).toContain("GitBackupStale");
    expect(alertNames).toContain("GitBackupRepoFailed");
    expect(alertNames).toContain("MonarchExportAuthExpired");
    expect(alertNames).toContain("MonarchExportStale");
    expect(alertNames).toContain("StormRedditOutreachAccountHold");

    const localGroups = getTemporalOpsScheduleRuleGroups();
    expect(localGroups.map((group) => group.name)).toEqual([
      "temporal-ddns",
      "temporal-git-backup",
      "temporal-monarch-export",
      "storm-promotion",
    ]);
  });

  test("evaluates DDNS and Git-Backup PromQL expressions cleanly in promtool", async () => {
    await runPromtoolFixture({
      evaluation_interval: "1m",
      tests: [
        // Healthy recent DDNS and Git-Backup runs do not fire
        {
          interval: "5m",
          input_series: [
            {
              series:
                'temporal_ddns_last_success_timestamp_seconds{target="ddns.sjer.red"}',
              values: "1800x7",
            },
            {
              series:
                'temporal_ddns_last_success_timestamp_seconds{target="ipv4.ddns.sjer.red"}',
              values: "1800x7",
            },
            {
              series:
                'temporal_ddns_updates_total{target="ddns.sjer.red",action="failed",outcome="failed"}',
              values: "0x7",
            },
            {
              series: "git_backup_last_success_timestamp_seconds",
              values: "1800x7",
            },
            {
              series:
                'git_backup_repo_success{owner="shepherdjerred",repository="monorepo"}',
              values: "1x7",
            },
            {
              series: "monarch_export_last_success_timestamp_seconds",
              values: "1800x7",
            },
            {
              series: "monarch_export_auth_expired",
              values: "0x7",
            },
            {
              series: 'storm_reddit_outreach_account_hold{hold="challenge"}',
              values: "0x7",
            },
            {
              series: 'storm_reddit_outreach_account_hold{hold="logged-out"}',
              values: "0x7",
            },
          ],
          promql_expr_test: [
            { expr: DDNS_SYNC_STALE_EXPR, eval_time: "30m", exp_samples: [] },
            {
              expr: DDNS_UPDATE_FAILING_EXPR,
              eval_time: "30m",
              exp_samples: [],
            },
            { expr: GIT_BACKUP_STALE_EXPR, eval_time: "30m", exp_samples: [] },
            {
              expr: GIT_BACKUP_REPO_FAILED_EXPR,
              eval_time: "30m",
              exp_samples: [],
            },
            {
              expr: MONARCH_EXPORT_STALE_EXPR,
              eval_time: "30m",
              exp_samples: [],
            },
            {
              expr: MONARCH_EXPORT_AUTH_EXPIRED_EXPR,
              eval_time: "30m",
              exp_samples: [],
            },
            {
              expr: STORM_REDDIT_OUTREACH_HOLD_EXPR,
              eval_time: "30m",
              exp_samples: [],
            },
          ],
        },
        // Stale / failing DDNS, Git-Backup, and held Reddit outreach fire for the offending labels
        {
          interval: "5m",
          input_series: [
            {
              series:
                'temporal_ddns_last_success_timestamp_seconds{target="ddns.sjer.red"}',
              values: "100x7",
            },
            {
              series:
                'temporal_ddns_last_success_timestamp_seconds{target="ipv4.ddns.sjer.red"}',
              values: "2400x7",
            },
            {
              series:
                'temporal_ddns_updates_total{target="ddns.sjer.red",action="failed",outcome="failed"}',
              values: "0+1x6",
            },
            {
              series:
                'git_backup_repo_success{owner="shepherdjerred",repository="broken-repo"}',
              values: "0x7",
            },
            {
              series: "monarch_export_auth_expired",
              values: "1x7",
            },
            {
              series: 'storm_reddit_outreach_account_hold{hold="challenge"}',
              values: "1x7",
            },
            {
              series: 'storm_reddit_outreach_account_hold{hold="logged-out"}',
              values: "0x7",
            },
          ],
          promql_expr_test: [
            {
              expr: DDNS_SYNC_STALE_EXPR,
              eval_time: "35m",
              exp_samples: [
                { labels: '{target="ddns.sjer.red"}', value: 2000 },
              ],
            },
            {
              expr: DDNS_UPDATE_FAILING_EXPR,
              eval_time: "30m",
              exp_samples: [{ labels: '{target="ddns.sjer.red"}', value: 6 }],
            },
            {
              expr: GIT_BACKUP_STALE_EXPR,
              eval_time: "30m",
              exp_samples: [{ labels: "{}", value: 1 }],
            },
            {
              expr: GIT_BACKUP_REPO_FAILED_EXPR,
              eval_time: "30m",
              exp_samples: [
                {
                  labels: '{owner="shepherdjerred",repository="broken-repo"}',
                  value: 0,
                },
              ],
            },
            {
              expr: MONARCH_EXPORT_STALE_EXPR,
              eval_time: "30m",
              exp_samples: [{ labels: "{}", value: 1 }],
            },
            {
              expr: MONARCH_EXPORT_AUTH_EXPIRED_EXPR,
              eval_time: "30m",
              exp_samples: [{ labels: "{}", value: 1 }],
            },
            {
              expr: STORM_REDDIT_OUTREACH_HOLD_EXPR,
              eval_time: "30m",
              exp_samples: [{ labels: '{hold="challenge"}', value: 1 }],
            },
          ],
        },
      ],
    });
  });
});

describe("StormRedditOutreachAccountHold lifecycle", () => {
  test("enforces StormRedditOutreachAccountHold 30m for duration and resolves when cleared", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "storm-promql-"));
    try {
      const templated = path.join(directory, "templated.json");
      const rules = path.join(directory, "rules.json");
      const cases = path.join(directory, "cases.json");
      await Bun.write(
        templated,
        JSON.stringify(renderStormPromotionGroup(true)),
      );
      await $`promtool check rules ${templated}`.quiet();
      await Bun.write(rules, JSON.stringify(renderStormPromotionGroup(false)));
      await Bun.write(
        cases,
        JSON.stringify({
          rule_files: [rules],
          evaluation_interval: "1m",
          tests: [
            {
              name: "stays silent under 30m, fires at 30m with hold label, and clears at 0",
              interval: "1m",
              input_series: [
                {
                  series:
                    'storm_reddit_outreach_account_hold{hold="challenge"}',
                  values: "1x31 0x5",
                },
                {
                  series:
                    'storm_reddit_outreach_account_hold{hold="logged-out"}',
                  values: "0x36",
                },
              ],
              alert_rule_test: [
                {
                  alertname: "StormRedditOutreachAccountHold",
                  eval_time: "29m",
                  exp_alerts: [],
                },
                {
                  alertname: "StormRedditOutreachAccountHold",
                  eval_time: "30m",
                  exp_alerts: [
                    {
                      exp_labels: {
                        alertname: "StormRedditOutreachAccountHold",
                        hold: "challenge",
                        severity: "warning",
                      },
                    },
                  ],
                },
                {
                  alertname: "StormRedditOutreachAccountHold",
                  eval_time: "35m",
                  exp_alerts: [],
                },
              ],
            },
          ],
        }),
      );
      await $`promtool test rules ${cases}`.quiet();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
