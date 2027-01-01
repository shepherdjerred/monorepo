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

const routedClaim = (
  name: string,
  route: string,
  routeState: string,
  values: string,
) => ({
  series: `kube_persistentvolumeclaim_labels{namespace="woodpecker-ci",persistentvolumeclaim="${name}",label_ci_sjer_red_workspace_route="${route}",label_ci_sjer_red_workspace_route_state="${routeState}"}`,
  values,
});

async function expectPromtoolPass(
  tests: Record<string, unknown>[],
): Promise<void> {
  await expectPromtoolRuleTestsPass(getCiRamPoolRuleGroups(), tests);
}

const UNAVAILABLE = {
  severity: "warning",
  category: "ci",
};

test("CIRamPoolUnavailable fires when the pool is missing or not online, and only then", async () => {
  await expectPromtoolPass([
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
  await expectPromtoolPass([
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

const ROUTED = {
  ready: "ram",
  full: "nvme-degraded",
  seeding: "nvme-degraded",
};
/** `count` claims decided in `routeState`, each present for `values`. */
const claims = (
  routeState: keyof typeof ROUTED,
  count: number,
  values: string,
) =>
  Array.from({ length: count }, (_, index) =>
    routedClaim(
      `wp-${routeState}-${String(index)}`,
      ROUTED[routeState],
      routeState,
      values,
    ),
  );

test("the 6h route share counts each claim once by the state it was decided in", async () => {
  await expectPromtoolPass([
    {
      // Short-lived claims come and go; each counts once within the window.
      input_series: [
        ...claims("ready", 6, "1x5 _x10"),
        ...claims("full", 4, "_x5 1x5 _x5"),
      ],
      promql_expr_test: [
        {
          expr: "ci_workspace:ram_route_claims:count6h",
          eval_time: "15m",
          exp_samples: [
            {
              labels: 'ci_workspace:ram_route_claims:count6h{state="ready"}',
              value: 6,
            },
            {
              labels: 'ci_workspace:ram_route_claims:count6h{state="full"}',
              value: 4,
            },
          ],
        },
        {
          expr: "ci_workspace:ram_route_share:ratio6h",
          eval_time: "15m",
          exp_samples: [
            {
              labels: 'ci_workspace:ram_route_share:ratio6h{state="ready"}',
              value: 0.6,
            },
            {
              labels: 'ci_workspace:ram_route_share:ratio6h{state="full"}',
              value: 0.4,
            },
          ],
        },
      ],
    },
  ]);
});

const BOOTED = 1000;
const bootTime = {
  series: `node_boot_time_seconds{node="liskov",instance="liskov:9100"}`,
  values: `${String(BOOTED)}x40`,
};
/** The RAM golden claim, created `createdAt` seconds into the test clock. */
const goldenRamClaim = (createdAt: number) => ({
  series: `kube_persistentvolumeclaim_created{namespace="woodpecker-ci",persistentvolumeclaim="woodpecker-workspace-golden-ram"}`,
  values: `${String(createdAt)}x40`,
});

test("CIRamWorkspaceUnavailable fires on unseeded or absent routing, never on a full pool", async () => {
  await expectPromtoolPass([
    {
      // No seed has started since boot: the golden claim predates it.
      input_series: [
        bootTime,
        goldenRamClaim(BOOTED - 600),
        // Back-to-back seeding-routed workflows keep a degraded claim present.
        routedClaim("wp-a-0-default", "nvme-degraded", "seeding", "1x9 _x11"),
        routedClaim("wp-b-0-default", "nvme-degraded", "seeding", "_x8 1x12"),
        routedClaim("wp-c-0-default", "ram", "ready", "1x20"),
      ],
      alert_rule_test: [
        {
          eval_time: "10m",
          alertname: "CIRamWorkspaceUnavailable",
          exp_alerts: [],
        },
        {
          eval_time: "17m",
          alertname: "CIRamWorkspaceUnavailable",
          exp_alerts: [{ exp_labels: { severity: "warning", category: "ci" } }],
        },
      ],
    },
    {
      // After a reboot the seed for the new pool is in flight: seeding is the
      // normal path, so it stays quiet however long it takes.
      input_series: [
        bootTime,
        goldenRamClaim(BOOTED + 300),
        routedClaim("wp-f-0-default", "nvme-degraded", "seeding", "1x30"),
      ],
      alert_rule_test: [
        {
          eval_time: "25m",
          alertname: "CIRamWorkspaceUnavailable",
          exp_alerts: [],
        },
      ],
    },
    {
      // No golden claim at all yet, and nothing seeding: it fires.
      input_series: [
        bootTime,
        routedClaim("wp-g-0-default", "nvme-degraded", "seeding", "1x30"),
      ],
      alert_rule_test: [
        {
          eval_time: "17m",
          alertname: "CIRamWorkspaceUnavailable",
          exp_alerts: [{ exp_labels: { severity: "warning", category: "ci" } }],
        },
      ],
    },
    {
      // An absent pool pages even while a seed is in flight.
      input_series: [
        bootTime,
        goldenRamClaim(BOOTED + 300),
        routedClaim("wp-h-0-default", "nvme-degraded", "absent", "1x30"),
      ],
      alert_rule_test: [
        {
          eval_time: "17m",
          alertname: "CIRamWorkspaceUnavailable",
          exp_alerts: [{ exp_labels: { severity: "warning", category: "ci" } }],
        },
      ],
    },
    {
      // A full pool routes to NVMe all day; that is capacity, not an outage.
      input_series: [
        routedClaim("wp-d-0-default", "nvme-degraded", "full", "1x30"),
        routedClaim(
          "wp-e-0-default",
          "nvme-degraded",
          "unpublished",
          "_x20 1x10",
        ),
      ],
      alert_rule_test: [
        {
          eval_time: "20m",
          alertname: "CIRamWorkspaceUnavailable",
          exp_alerts: [],
        },
      ],
    },
  ]);
});

test("CIRamPoolUndersized fires only for a sustained full share above 36% of enough claims", async () => {
  await expectPromtoolPass([
    {
      // 14 of 20 claims found the pool full: 70%.
      input_series: [
        ...claims("full", 14, "1x60"),
        ...claims("ready", 6, "1x60"),
      ],
      alert_rule_test: [
        { eval_time: "20m", alertname: "CIRamPoolUndersized", exp_alerts: [] },
        {
          eval_time: "40m",
          alertname: "CIRamPoolUndersized",
          exp_alerts: [
            {
              exp_labels: {
                severity: "warning",
                category: "ci-capacity",
                state: "full",
              },
            },
          ],
        },
      ],
    },
    {
      // 4 of 20 (20%), about the expected share: quiet.
      input_series: [
        ...claims("full", 4, "1x60"),
        ...claims("ready", 16, "1x60"),
      ],
      alert_rule_test: [
        { eval_time: "40m", alertname: "CIRamPoolUndersized", exp_alerts: [] },
      ],
    },
    {
      // 10 of 15 is 67%, but too few claims to mean anything.
      input_series: [
        ...claims("full", 10, "1x60"),
        ...claims("ready", 5, "1x60"),
      ],
      alert_rule_test: [
        { eval_time: "40m", alertname: "CIRamPoolUndersized", exp_alerts: [] },
      ],
    },
  ]);
});

test("CIRamPoolOverReservation fires when the pool's tmpfs holds more than its reservation for 15 minutes", async () => {
  const reserved = ciRamPoolMemoryGib();
  const over = String(reserved + 1);
  const under = String(reserved - 2);
  await expectPromtoolPass([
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
                category: "ci-capacity",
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

const routeVersion = (values: string) => ({
  series: `kube_configmap_metadata_resource_version{namespace="woodpecker-ci",configmap="ci-workspace-route",instance="kube-state-metrics:8080"}`,
  values,
});

test("CIRamRouteStale fires once the route ConfigMap has not changed for 15 minutes", async () => {
  await expectPromtoolPass([
    {
      // Published every minute for 10 minutes, then nothing.
      input_series: [routeVersion("1000+15x10 1150x30")],
      alert_rule_test: [
        { eval_time: "10m", alertname: "CIRamRouteStale", exp_alerts: [] },
        // Unchanged for 5 minutes from 15m: pending, not yet firing.
        { eval_time: "20m", alertname: "CIRamRouteStale", exp_alerts: [] },
        {
          eval_time: "27m",
          alertname: "CIRamRouteStale",
          exp_alerts: [
            {
              exp_labels: {
                severity: "warning",
                category: "ci",
                namespace: "woodpecker-ci",
                configmap: "ci-workspace-route",
                instance: "kube-state-metrics:8080",
              },
            },
          ],
        },
      ],
    },
    {
      // A publisher that keeps publishing on an idle pool stays quiet.
      input_series: [routeVersion("1000+15x40")],
      alert_rule_test: [
        { eval_time: "30m", alertname: "CIRamRouteStale", exp_alerts: [] },
      ],
    },
  ]);
});

const datasetUsed = (dataset: string, values: string) => ({
  series: `zfs_dataset_used_bytes{node="liskov",dataset_name="${dataset}",instance="liskov:9100"}`,
  values,
});

test("CIRamWorkspaceNearQuota records a RAM dataset past 85% of its 12Gi quota, never the pool root or NVMe", async () => {
  const near = String(Math.ceil(0.86 * 12 * GIB));
  const under = String(Math.floor(0.84 * 12 * GIB));
  await expectPromtoolPass([
    {
      input_series: [
        // A verify that grows past 85% for five minutes.
        datasetUsed("zfspv-pool-ram/pvc-a", `${under}x3 ${near}x5`),
      ],
      alert_rule_test: [
        {
          eval_time: "3m",
          alertname: "CIRamWorkspaceNearQuota",
          exp_alerts: [],
        },
        {
          eval_time: "7m",
          alertname: "CIRamWorkspaceNearQuota",
          exp_alerts: [
            {
              exp_labels: {
                severity: "warning",
                category: "ci-capacity",
                node: "liskov",
              },
            },
          ],
        },
      ],
    },
    {
      // The pool root sums every workspace, and NVMe workspaces have 32Gi.
      input_series: [
        datasetUsed("zfspv-pool-ram", `${String(20 * GIB)}x10`),
        datasetUsed("zfspv-pool-nvme/pvc-b", `${String(20 * GIB)}x10`),
        datasetUsed("zfspv-pool-ram/pvc-c", `${under}x10`),
      ],
      alert_rule_test: [
        {
          eval_time: "8m",
          alertname: "CIRamWorkspaceNearQuota",
          exp_alerts: [],
        },
      ],
    },
  ]);
});
