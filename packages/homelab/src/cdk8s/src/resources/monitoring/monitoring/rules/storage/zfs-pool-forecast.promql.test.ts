import { test } from "vitest";
import { expectPromtoolRuleTestsPass } from "./promtool-test.ts";
import {
  zfsPoolCriticalForecastRule,
  zfsPoolForecastRule,
} from "./zfs-pool-forecast.ts";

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

/** Usable space as each dataset reports it; a pool's name has no slash. */
const usable = (dataset: string, values: string) => ({
  series: `zfs_dataset_available_bytes{node="torvalds",pod="a",dataset_name="${dataset}"}`,
  values,
});
const NVME = "zfspv-pool-nvme";

/** Whether the critical alert fires at each hour. */
async function expectCritical(
  series: { series: string; values: string }[],
  hours: { hour: number; fires: boolean }[],
): Promise<void> {
  const alert = {
    exp_labels: {
      severity: "critical",
      category: "storage",
      node: "torvalds",
      dataset_name: NVME,
    },
  };
  await expectPromtoolRuleTestsPass(
    [{ name: "zfs-pool-critical", rules: [zfsPoolCriticalForecastRule()] }],
    [
      {
        interval: "5m",
        input_series: series,
        alert_rule_test: hours.map(({ hour, fires }) => ({
          eval_time: `${String(hour)}h`,
          alertname: "ZfsPoolProjectedFullWithin7Days",
          exp_alerts: fires ? [alert] : [],
        })),
      },
    ],
    EVALUATION_INTERVAL,
  );
}

test("a pool turns critical 12 hours after it has 7 days left", async () => {
  // Loses 120 GiB a day, so 840 GiB is 7 days. It gets there at hour 72.
  await expectCritical(
    [
      usable(NVME, falling(1200, 5, 200)),
      // Neither a volume in the pool nor the RAM pool raises it.
      usable(`${NVME}/pvc-1`, falling(1200, 5, 200)),
      usable("zfspv-pool-ram", falling(400, 2, 180)),
    ],
    [
      { hour: 60, fires: false }, // 7.5 days left.
      { hour: 82, fires: false },
      { hour: 86, fires: true },
    ],
  );
});

test("growth that speeds up turns critical before the 7-day trend would", async () => {
  // Five quiet days at 24 GiB a day, then 144 GiB a day.
  await expectCritical(
    [usable(NVME, `${falling(1200, 1, 120)} ${falling(1080, 6, 72)}`)],
    [{ hour: 174, fires: true }],
  );
});

test("one large write and short history are not critical", async () => {
  // 100 GiB in 6 hours, then nothing, with 900 GiB left.
  await expectCritical(
    [
      usable(
        NVME,
        `${falling(1000, 0, 60)} ${falling(1000, 100 / 6, 6)} ${falling(900, 0, 60)}`,
      ),
    ],
    [72, 84, 96].map((hour) => ({ hour, fires: false })),
  );
  await expectCritical(
    [usable(NVME, falling(400, 5, 30))],
    [{ hour: 30, fires: false }],
  );
});
