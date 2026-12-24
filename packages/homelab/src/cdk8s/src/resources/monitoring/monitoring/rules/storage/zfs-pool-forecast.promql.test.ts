import { test } from "vitest";
import { expectPromtoolRuleTestsPass } from "./promtool-test.ts";
import { zfsPoolForecastRule } from "./zfs-pool-forecast.ts";

const GIB = 1024 ** 3;

/** The rule's trend has hourly points, so evaluating more often adds nothing. */
const EVALUATION_INTERVAL = "1h";

/** Free space reported by one node-exporter pod. */
const free = (pod: string, zpool: string, values: string) => ({
  series: `zfs_zpool_free_bytes{node="torvalds",pod="${pod}",zpool_name="${zpool}"}`,
  values,
});
/** Loses `perHour` GiB an hour, sampled every 5 minutes. */
const falling = (from: number, perHour: number, hours: number) =>
  `${String(from * GIB)}-${String((perHour * GIB) / 12)}x${String(hours * 12)}`;

const NVME_ALERT = {
  exp_labels: {
    severity: "warning",
    category: "storage",
    node: "torvalds",
    zpool_name: "zfspv-pool-nvme",
  },
};

async function expectAlertsAt(
  hour: number,
  series: { series: string; values: string }[],
  alerts: (typeof NVME_ALERT)[],
): Promise<void> {
  await expectPromtoolRuleTestsPass(
    [{ name: "zfs-pool-forecast", rules: [zfsPoolForecastRule()] }],
    [
      {
        interval: "5m",
        input_series: series,
        alert_rule_test: [
          {
            eval_time: `${String(hour)}h`,
            alertname: "ZfsPoolProjectedFull",
            exp_alerts: alerts,
          },
        ],
      },
    ],
    EVALUATION_INTERVAL,
  );
}

test("a pool losing 48 GiB a day with 480 GiB left alerts across an exporter restart", async () => {
  await expectAlertsAt(
    160,
    [
      free("old", "zfspv-pool-nvme", falling(800, 2, 80)),
      free("new", "zfspv-pool-nvme", `_x972 ${falling(638, 2, 100)}`),
      // The RAM workspace pool fills and empties by design.
      free("old", "zfspv-pool-ram", falling(400, 2, 180)),
    ],
    [NVME_ALERT],
  );
});

test("stays quiet for slow growth, shrinking use and short history", async () => {
  await expectAlertsAt(
    160,
    [
      free("a", "zfspv-pool-nvme", falling(2000, 1, 180)),
      free("a", "zfspv-pool-hdd", `${String(GIB)}+${String(GIB)}x2160`),
    ],
    [],
  );
  await expectAlertsAt(
    48,
    [free("a", "zfspv-pool-nvme", falling(200, 2, 60))],
    [],
  );
});
