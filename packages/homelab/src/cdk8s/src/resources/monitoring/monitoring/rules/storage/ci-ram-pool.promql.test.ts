import { test } from "vitest";
import { expectPromtoolRuleTestsPass } from "./promtool-test.ts";
import { getCiRamPoolRuleGroups } from "./ci-ram-pool.ts";
import { ciRamPoolMemoryGib } from "@shepherdjerred/homelab/cdk8s/src/resources/ci-ram-pool.ts";

const GIB = 1024 ** 3;
const state = (zpool: string, value: string) => ({
  series: `node_zfs_zpool_state{node="liskov",zpool="${zpool}",state="online",instance="liskov:9100"}`,
  values: value,
});
const available = (value: string) => ({
  series: `zfs_dataset_available_bytes{node="liskov",dataset_name="zfspv-pool-ram",instance="liskov:9100"}`,
  values: value,
});
const TMPFS_BYTES = 25 * GIB;
/** A tmpfs's size and its available bytes, as node-exporter reports them. */
const tmpfs = (mountpoint: string, usedValues: string) => [
  {
    series: `node_filesystem_size_bytes{node="liskov",mountpoint="${mountpoint}",fstype="tmpfs",device="ci-ram-pool",instance="liskov:9100"}`,
    values: `${String(TMPFS_BYTES)}x40`,
  },
  {
    series: `node_filesystem_avail_bytes{node="liskov",mountpoint="${mountpoint}",fstype="tmpfs",device="ci-ram-pool",instance="liskov:9100"}`,
    // Each step is "<used GiB>x<count>"; available is the size less it.
    values: usedValues
      .split(" ")
      .map((step) => {
        const [usedGib = "", count = ""] = step.split("x");
        return `${String(TMPFS_BYTES - Number(usedGib) * GIB)}x${count}`;
      })
      .join(" "),
  },
];
const zfsUsed = (value: string) => ({
  series: `zfs_dataset_used_bytes{node="liskov",dataset_name="zfspv-pool-ram",instance="liskov:9100"}`,
  values: value,
});

const claim = (name: string, route: string, values: string) => ({
  series: `kube_persistentvolumeclaim_labels{namespace="woodpecker-ci",persistentvolumeclaim="${name}",label_ci_sjer_red_workspace_route="${route}"}`,
  values,
});

async function runPromtool(tests: Record<string, unknown>[]): Promise<void> {
  await expectPromtoolRuleTestsPass(getCiRamPoolRuleGroups(), tests);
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

test("CIRamWorkspaceDegraded fires after 15 minutes of claims routed to NVMe, not for RAM claims", async () => {
  await runPromtool([
    {
      // Back-to-back degraded workflows keep a degraded claim present.
      input_series: [
        claim("wp-a-0-default", "nvme-degraded", "1x9 _x11"),
        claim("wp-b-0-default", "nvme-degraded", "_x8 1x12"),
        claim("wp-c-0-default", "ram", "1x20"),
      ],
      alert_rule_test: [
        {
          eval_time: "10m",
          alertname: "CIRamWorkspaceDegraded",
          exp_alerts: [],
        },
        {
          eval_time: "17m",
          alertname: "CIRamWorkspaceDegraded",
          exp_alerts: [{ exp_labels: { severity: "warning", category: "ci" } }],
        },
      ],
    },
    {
      input_series: [claim("wp-c-0-default", "ram", "1x20")],
      alert_rule_test: [
        {
          eval_time: "17m",
          alertname: "CIRamWorkspaceDegraded",
          exp_alerts: [],
        },
      ],
    },
  ]);
});

test("CIRamPoolOverReservation fires when the pool's tmpfs holds more than its reservation for 15 minutes", async () => {
  const reserved = ciRamPoolMemoryGib();
  const over = String(reserved + 1);
  const under = String(reserved - 2);
  await runPromtool([
    {
      input_series: [
        // Resident above the reservation for 20 minutes, after 5 under it,
        // while ZFS reports far less: freed space autotrim has not returned.
        ...tmpfs("/var/mnt/ci-ram-pool", `${under}x5 ${over}x20`),
        zfsUsed(`${String(4 * GIB)}x25`),
        // Another tmpfs, such as a verify pod's RAM scratch, never counts.
        ...tmpfs(
          "/var/lib/kubelet/pods/a/volumes/kubernetes.io~empty-dir/scratch",
          `${String(reserved + 6)}x25`,
        ),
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
                mountpoint: "/var/mnt/ci-ram-pool",
              },
            },
          ],
        },
      ],
    },
    {
      // A 10-minute excursion above it, then back under: quiet. ZFS used
      // bytes above it alone do not fire either.
      input_series: [
        ...tmpfs("/var/mnt/ci-ram-pool", `${over}x10 ${under}x15`),
        zfsUsed(`${String((reserved + 4) * GIB)}x25`),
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
