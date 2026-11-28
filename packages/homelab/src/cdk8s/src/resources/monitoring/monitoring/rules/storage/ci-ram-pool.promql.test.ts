import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";
import { expectPromtoolRulesPass } from "./promtool-test.ts";
import { getCiRamPoolRuleGroups } from "./ci-ram-pool.ts";

const GIB = 1024 ** 3;
const state = (zpool: string, value: string) => ({
  series: `node_zfs_zpool_state{node="liskov",zpool="${zpool}",state="online",instance="liskov:9100"}`,
  values: value,
});
const available = (value: string) => ({
  series: `zfs_dataset_available_bytes{node="liskov",dataset_name="zfspv-pool-ram",instance="liskov:9100"}`,
  values: value,
});
const used = (dataset: string, value: string) => ({
  series: `zfs_dataset_used_bytes{node="liskov",dataset_name="${dataset}",instance="liskov:9100"}`,
  values: value,
});

async function runPromtool(tests: Record<string, unknown>[]): Promise<void> {
  const directory = await mkdtemp(path.join(tmpdir(), "ci-ram-pool-rules-"));
  try {
    const rules = getCiRamPoolRuleGroups().map((group) => ({
      ...group,
      // Labels and timing are under test; annotations are prose.
      rules: (group.rules ?? []).map(({ annotations: _prose, ...rule }) => ({
        ...rule,
        expr: rule.expr.value,
      })),
    }));
    await Bun.write(
      path.join(directory, "rules.json"),
      JSON.stringify({ groups: rules }),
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

const UNAVAILABLE = {
  severity: "warning",
  category: "ci",
};

test("CIRamPoolUnavailable fires when the pool is missing or not online, and only then", async () => {
  await runPromtool([
    {
      // Never imported (a reboot whose DaemonSet cannot re-create it).
      input_series: [state("zfspv-pool-nvme", "1x20")],
      alert_rule_test: [
        {
          eval_time: "15m",
          alertname: "CIRamPoolUnavailable",
          exp_alerts: [
            {
              exp_labels: {
                ...UNAVAILABLE,
                node: "liskov",
                zpool: "zfspv-pool-ram",
                state: "online",
              },
            },
          ],
        },
      ],
    },
    {
      // Imported but faulted.
      input_series: [state("zfspv-pool-ram", "0x20")],
      alert_rule_test: [
        {
          eval_time: "15m",
          alertname: "CIRamPoolUnavailable",
          exp_alerts: [
            {
              exp_labels: {
                ...UNAVAILABLE,
                node: "liskov",
                zpool: "zfspv-pool-ram",
              },
            },
          ],
        },
      ],
    },
    {
      // Online: quiet. A pool re-created within the 10m window stays quiet too.
      input_series: [state("zfspv-pool-ram", "_x5 1x15")],
      alert_rule_test: [
        { eval_time: "4m", alertname: "CIRamPoolUnavailable", exp_alerts: [] },
        { eval_time: "15m", alertname: "CIRamPoolUnavailable", exp_alerts: [] },
      ],
    },
  ]);
});

test("CIRamPoolSpaceLow fires below 2 GiB free after five minutes", async () => {
  await runPromtool([
    {
      input_series: [available(`${String(8 * GIB)}x5 ${String(GIB)}x10`)],
      alert_rule_test: [
        { eval_time: "4m", alertname: "CIRamPoolSpaceLow", exp_alerts: [] },
        { eval_time: "8m", alertname: "CIRamPoolSpaceLow", exp_alerts: [] },
        {
          eval_time: "12m",
          alertname: "CIRamPoolSpaceLow",
          exp_alerts: [
            {
              exp_labels: {
                severity: "warning",
                category: "ci",
                node: "liskov",
                dataset_name: "zfspv-pool-ram",
              },
            },
          ],
        },
      ],
    },
  ]);
});

test("CIRamPoolOverReservation fires when the pool holds more than its 12 GiB reservation for 15 minutes", async () => {
  await runPromtool([
    {
      input_series: [
        // 13 GiB for 20 minutes, after 5 minutes under the reservation.
        used("zfspv-pool-ram", `${String(10 * GIB)}x5 ${String(13 * GIB)}x20`),
        // A child dataset's bytes are already in the pool's root dataset.
        used("zfspv-pool-ram/pvc-a", `${String(13 * GIB)}x25`),
      ],
      alert_rule_test: [
        {
          eval_time: "15m",
          alertname: "CIRamPoolOverReservation",
          exp_alerts: [],
        },
        {
          eval_time: "22m",
          alertname: "CIRamPoolOverReservation",
          exp_alerts: [
            {
              exp_labels: {
                severity: "warning",
                category: "ci",
                node: "liskov",
                dataset_name: "zfspv-pool-ram",
              },
            },
          ],
        },
      ],
    },
    {
      // A 10-minute excursion above it, then back under: quiet.
      input_series: [
        used("zfspv-pool-ram", `${String(13 * GIB)}x10 ${String(11 * GIB)}x15`),
      ],
      alert_rule_test: [
        {
          eval_time: "12m",
          alertname: "CIRamPoolOverReservation",
          exp_alerts: [],
        },
        {
          eval_time: "24m",
          alertname: "CIRamPoolOverReservation",
          exp_alerts: [],
        },
      ],
    },
  ]);
});
