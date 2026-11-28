import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";
import { expectPromtoolRulesPass } from "./promtool-test.ts";
import { getZfsAdvancedRuleGroups } from "./zfs-advanced.ts";
import { getZfsMaintenanceRuleGroups } from "./zfs-maintenance.ts";

const GIB = 1024 ** 3;
const UNDER_TEST = new Set([
  "ZfsScrubOverdue",
  "ZfsPoolCapacityHigh",
  "ZfsPoolCapacityCritical",
]);
const pool = (metric: string, zpool: string, values: string) => ({
  series: `${metric}{instance="liskov:9134",zpool_name="${zpool}"}`,
  values,
});

async function runPromtool(tests: Record<string, unknown>[]): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), "zfs-ram-pool-rules-"));
  try {
    const groups = [
      ...getZfsMaintenanceRuleGroups(),
      ...getZfsAdvancedRuleGroups(),
    ].map((group) => ({
      name: group.name,
      // Labels and timing are under test; annotations are prose.
      rules: (group.rules ?? [])
        .filter((rule) => UNDER_TEST.has(rule.alert ?? ""))
        .map(({ annotations: _prose, ...rule }) => ({
          ...rule,
          expr: rule.expr.value,
        })),
    }));
    await Bun.write(
      path.join(directory, "rules.json"),
      JSON.stringify({
        groups: groups.filter(({ rules }) => rules.length > 0),
      }),
    );
    const testFile = path.join(directory, "tests.json");
    await Bun.write(
      testFile,
      JSON.stringify({
        rule_files: ["rules.json"],
        evaluation_interval: "1m",
        tests: tests.map((entry) => ({ interval: "1m", ...entry })),
      }),
    );
    await expectPromtoolRulesPass(testFile);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("the RAM workspace pool is exempt from the scrub-overdue alert that still covers durable pools", async () => {
  // Neither pool has completed a scrub in over nine days, and neither is scrubbing.
  await runPromtool([
    {
      input_series: ["zfspv-pool-nvme", "zfspv-pool-ram"].flatMap((zpool) => [
        pool(
          "zfs_zpool_last_scrub_completion_timestamp",
          zpool,
          "-1000000x130",
        ),
        pool("zfs_zpool_scan_state", zpool, "0x130"),
      ]),
      alert_rule_test: [
        {
          eval_time: "2h",
          alertname: "ZfsScrubOverdue",
          exp_alerts: [
            {
              exp_labels: {
                severity: "warning",
                instance: "liskov:9134",
                zpool_name: "zfspv-pool-nvme",
              },
            },
          ],
        },
      ],
    },
  ]);
});

test("the RAM workspace pool is exempt from the pool capacity alerts that still cover durable pools", async () => {
  // Both pools are about 95% full for 40 minutes.
  await runPromtool([
    {
      input_series: [
        pool(
          "zfs_zpool_size_bytes",
          "zfspv-pool-nvme",
          `${String(100 * GIB)}x40`,
        ),
        pool(
          "zfs_zpool_free_bytes",
          "zfspv-pool-nvme",
          `${String(5 * GIB)}x40`,
        ),
        pool(
          "zfs_zpool_size_bytes",
          "zfspv-pool-ram",
          `${String(24 * GIB)}x40`,
        ),
        pool("zfs_zpool_free_bytes", "zfspv-pool-ram", `${String(GIB)}x40`),
      ],
      alert_rule_test: ["ZfsPoolCapacityHigh", "ZfsPoolCapacityCritical"].map(
        (alertname) => ({
          eval_time: "40m",
          alertname,
          exp_alerts: [
            {
              exp_labels: {
                severity:
                  alertname === "ZfsPoolCapacityCritical"
                    ? "critical"
                    : "warning",
                category: "storage",
                instance: "liskov:9134",
                zpool_name: "zfspv-pool-nvme",
              },
            },
          ],
        }),
      ),
    },
  ]);
});
