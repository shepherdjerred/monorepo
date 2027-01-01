import { $ } from "bun";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import {
  getMergeRuleGroups,
  MERGE_QUEUE_BACKLOG_AGE_SECONDS,
  MERGE_TICK_STALE_SECONDS,
  MERGE_TRAIN_STALL_SECONDS,
} from "./merge.ts";

function serializeAnnotations(annotations: Record<string, string>) {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(annotations)) {
    out[key] = value
      .replaceAll('{{ "{{" }}', "{{")
      .replaceAll('{{ "}}" }}', "}}");
  }
  return out;
}

function buildRuleFile(withAnnotations: boolean) {
  return {
    groups: getMergeRuleGroups().map(({ name, rules = [] }) => ({
      name,
      rules: rules.map(
        ({ alert, expr, for: duration, labels, annotations }) => ({
          alert,
          expr: expr.value,
          for: duration,
          labels,
          ...(withAnnotations && annotations !== undefined
            ? { annotations: serializeAnnotations(annotations) }
            : {}),
        }),
      ),
    })),
  };
}

const HUB_LABELS =
  'namespace="alert-dashboard",service="alert-dashboard-alert-dashboard-service"';
const TICK_LABELS =
  'namespace="temporal",pod="infra-a",temporal_namespace="prod",schedule_id="merge-tick",workflow_type="runMergeTick"';

function buildPromtoolCases() {
  return [
    {
      name: "MergeTrainStalled fires on stalled active train when main is green",
      interval: "1m",
      // At eval_time 70m (4200s), last_progress = 600s -> age 3600s > 2700s for >10m.
      input_series: [
        {
          series: `merge_train_last_progress_timestamp_seconds{${HUB_LABELS}}`,
          values: "600x80",
        },
        {
          series: `merge_train_active_count{${HUB_LABELS},state="verifying"}`,
          values: "1x80",
        },
        {
          series: `merge_queue_batches{${HUB_LABELS},state="queued"}`,
          values: "1x80",
        },
        {
          series: `merge_main_ci_red{${HUB_LABELS}}`,
          values: "0x80",
        },
      ],
      alert_rule_test: [
        {
          alertname: "MergeTrainStalled",
          eval_time: "60m",
          exp_alerts: [],
        },
        {
          alertname: "MergeTrainStalled",
          eval_time: "70m",
          exp_alerts: [{ exp_labels: { severity: "warning", category: "ci" } }],
        },
      ],
    },
    {
      name: "MergeTrainStalled stays quiet during idle queues or red main holds",
      interval: "1m",
      input_series: [
        {
          series: `merge_train_last_progress_timestamp_seconds{${HUB_LABELS}}`,
          values: "600x80",
        },
        {
          series: `merge_train_active_count{${HUB_LABELS},state="verifying"}`,
          values: "0x40 1x40",
        },
        {
          series: `merge_queue_batches{${HUB_LABELS},state="queued"}`,
          values: "0x40 2x40",
        },
        {
          series: `merge_main_ci_red{${HUB_LABELS}}`,
          values: "0x40 1x40",
        },
      ],
      alert_rule_test: [
        {
          alertname: "MergeTrainStalled",
          eval_time: "35m",
          exp_alerts: [],
        },
        {
          alertname: "MergeTrainStalled",
          eval_time: "75m",
          exp_alerts: [],
        },
      ],
    },
    {
      name: "MergeConfigExtensionErrors fires on >=2 errors in 15m, not on a single transient error",
      interval: "1m",
      input_series: [
        {
          series: `merge_train_config_errors_total{${HUB_LABELS}}`,
          values: "0x5 1x20 3x15",
        },
      ],
      alert_rule_test: [
        {
          alertname: "MergeConfigExtensionErrors",
          eval_time: "12m",
          exp_alerts: [],
        },
        {
          alertname: "MergeConfigExtensionErrors",
          eval_time: "30m",
          exp_alerts: [
            { exp_labels: { severity: "critical", category: "ci" } },
          ],
        },
      ],
    },
    {
      name: "MergeTickStale fires when merge-tick stops succeeding while observations are fresh",
      interval: "1m",
      // At eval_time 35m (2100s), last_success = 600s -> age 1500s > 900s for >5m, obs = 2000s (fresh).
      input_series: [
        {
          series: `temporal_schedule_last_success_timestamp_seconds{${TICK_LABELS}}`,
          values: "600x40",
        },
        {
          series: `temporal_schedule_observation_timestamp_seconds{${TICK_LABELS}}`,
          values: "600+60x40",
        },
      ],
      alert_rule_test: [
        {
          alertname: "MergeTickStale",
          eval_time: "20m",
          exp_alerts: [],
        },
        {
          alertname: "MergeTickStale",
          eval_time: "35m",
          exp_alerts: [{ exp_labels: { severity: "warning", category: "ci" } }],
        },
      ],
    },
    {
      name: "MergeTickStale stays quiet when ops-snapshot observations are stale",
      interval: "1m",
      input_series: [
        {
          series: `temporal_schedule_last_success_timestamp_seconds{${TICK_LABELS}}`,
          values: "100x45",
        },
        {
          series: `temporal_schedule_observation_timestamp_seconds{${TICK_LABELS}}`,
          values: "100x45",
        },
      ],
      alert_rule_test: [
        {
          alertname: "MergeTickStale",
          eval_time: "40m",
          exp_alerts: [],
        },
      ],
    },
    {
      name: "MergeQueueBacklogGrowing fires on >=3 waiting batches over 2h when main is green, suppressed on red main",
      interval: "1m",
      input_series: [
        {
          series: `merge_queue_oldest_queued_age_seconds{${HUB_LABELS}}`,
          values: `${String(MERGE_QUEUE_BACKLOG_AGE_SECONDS + 300)}x40`,
        },
        {
          series: `merge_queue_batches{${HUB_LABELS},state="queued"}`,
          values: "3x40",
        },
        {
          series: `merge_main_ci_red{${HUB_LABELS}}`,
          values: "0x20 1x20",
        },
      ],
      alert_rule_test: [
        {
          alertname: "MergeQueueBacklogGrowing",
          eval_time: "18m",
          exp_alerts: [{ exp_labels: { severity: "warning", category: "ci" } }],
        },
        {
          alertname: "MergeQueueBacklogGrowing",
          eval_time: "35m",
          exp_alerts: [],
        },
      ],
    },
  ];
}

test("Merge Queue Prometheus rules validate with promtool and guard against idle queues and red main holds", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "merge-promql-"));
  try {
    const templated = path.join(directory, "templated.json");
    const rules = path.join(directory, "rules.json");
    const cases = path.join(directory, "cases.json");
    await Bun.write(templated, JSON.stringify(buildRuleFile(true)));
    await $`promtool check rules ${templated}`.quiet();
    await Bun.write(rules, JSON.stringify(buildRuleFile(false)));
    await Bun.write(
      cases,
      JSON.stringify({
        rule_files: [rules],
        evaluation_interval: "1m",
        tests: buildPromtoolCases(),
      }),
    );
    await $`promtool test rules ${cases}`.quiet();
    expect(MERGE_TRAIN_STALL_SECONDS).toBe(2700);
    expect(MERGE_TICK_STALE_SECONDS).toBe(900);
    expect(MERGE_QUEUE_BACKLOG_AGE_SECONDS).toBe(7200);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
