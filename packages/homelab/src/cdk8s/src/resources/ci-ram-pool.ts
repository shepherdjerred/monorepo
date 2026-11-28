import type { Chart } from "cdk8s";
import { ApiObject, Duration, JsonPatch, Size } from "cdk8s";
import {
  Cpu,
  DaemonSet,
  Node,
  NodeLabelQuery,
  Probe,
  SeccompProfileType,
  ServiceAccount,
  Volume,
} from "cdk8s-plus-31";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import {
  CI_NODE_HOSTNAME,
  ciNodeTaintedNode,
} from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import { INFRASTRUCTURE_PRIORITY } from "@shepherdjerred/homelab/cdk8s/src/misc/priority-classes.ts";
import { CI_ADMISSION_BUDGET } from "@shepherdjerred/homelab/cdk8s/src/misc/woodpecker.ts";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { dnsEgressRule } from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { NODE_TUNING_NAMESPACE } from "@shepherdjerred/homelab/cdk8s/src/resources/cpu-power-cap.ts";

const GIB = 1024 ** 3;

/** The RAM-backed ZFS pool on liskov. The `zfspv-pool-` prefix puts it under the weekly ZFS maintenance schedule. */
export const CI_RAM_POOL = "zfspv-pool-ram";
/**
 * Bytes ZFS may allocate: the size of the sparse file the pool lives on. The
 * file only takes memory for the blocks ZFS has written and not yet freed;
 * `autotrim` punches freed blocks back out of it.
 */
export const CI_RAM_POOL_VDEV_GIB = 24;
/**
 * The tmpfs holding the vdev file is 1 GiB larger than the file. ZFS runs out
 * of space, and returns ENOSPC to the writer, before tmpfs could refuse one of
 * ZFS's own vdev writes and fault the pool.
 */
export const CI_RAM_POOL_TMPFS_GIB = CI_RAM_POOL_VDEV_GIB + 1;
/**
 * Measured 2026-11-28 on a live verify workspace (2.36 GB of its new outputs
 * and a tenth of its node_modules): zstd-1 at ashift 9 allocates 0.553 of the
 * new outputs' bytes and 0.329 of node_modules, against 0.669 and 0.514 for
 * the NVMe pool's lz4 at ashift 12. zstd-3 saves under 3% more for twice the
 * CPU, which liskov runs short of first.
 */
export const CI_RAM_POOL_COMPRESSION = "zstd-1";
/** Where the pool's tmpfs is mounted, as a path inside the host root. */
export const CI_RAM_POOL_DIR = "/var/mnt/ci-ram-pool";

const NAME = "ci-ram-pool";
const HOST_ROOT = "/host";
const ZPOOL = `chroot ${HOST_ROOT} /usr/local/sbin/zpool`;

/** The pool's reserved memory, from the CI admission budget it is carved from. */
export function ciRamPoolMemoryGib(): number {
  const match = /^(\d+)Gi$/u.exec(CI_ADMISSION_BUDGET.ramPool.memory);
  if (match?.[1] === undefined) {
    throw new Error(
      `ramPool.memory must be whole Gi: ${CI_ADMISSION_BUDGET.ramPool.memory}`,
    );
  }
  return Number(match[1]);
}

/**
 * Creates the pool when it is not imported, then exits non-zero the moment it
 * is anything but ONLINE. It never destroys or re-creates a pool that exists:
 * a pool in any other state is reported and left for an operator.
 */
export function ciRamPoolScript(): string {
  const mount = `${HOST_ROOT}${CI_RAM_POOL_DIR}`;
  return `
set -eu

POOL="${CI_RAM_POOL}"

# Sets state to the pool's health, or to "" when it is not imported. zpool's
# own message for a missing pool stays in /tmp for the logs that follow.
read_state() {
  if ${ZPOOL} list -H -o name "$POOL" >/tmp/zpool-list.out 2>&1; then
    state="$(${ZPOOL} list -H -o health "$POOL")"
  else
    state=""
  fi
}

create_pool() {
  mkdir -p "${mount}"
  if [ -n "$(ls -A "${mount}")" ]; then
    echo "FATAL: ${CI_RAM_POOL_DIR} is not empty but $POOL is not imported; inspect it before removing anything (packages/homelab/src/talos/liskov/README.md, RAM workspace pool)." >&2
    exit 1
  fi
  # The tmpfs lives in this container's mount namespace. ZFS holds the vdev
  # file open, which keeps the tmpfs alive across container restarts; after a
  # reboot nothing is imported (cachefile=none) and this creates a new pool.
  mount -t tmpfs -o "size=${String(CI_RAM_POOL_TMPFS_GIB * GIB)},mode=0700,huge=never" ${NAME} "${mount}"
  truncate -s ${String(CI_RAM_POOL_VDEV_GIB * GIB)} "${mount}/vdev"
  ${ZPOOL} create \\
    -o ashift=9 -o autotrim=on -o cachefile=none -o failmode=continue \\
    -O compression=${CI_RAM_POOL_COMPRESSION} -O primarycache=metadata \\
    -O sync=disabled -O atime=off -O canmount=off -O mountpoint=none \\
    "$POOL" "${CI_RAM_POOL_DIR}/vdev"
  echo "Created $POOL: ${String(CI_RAM_POOL_VDEV_GIB)} GiB sparse vdev on a ${String(CI_RAM_POOL_TMPFS_GIB)} GiB tmpfs"
}

read_state
case "$state" in
  "") create_pool ;;
  ONLINE) echo "$POOL is already ONLINE; leaving it as it is" ;;
  *)
    echo "FATAL: $POOL is $state. It is never destroyed automatically; follow the RAM workspace pool runbook." >&2
    exit 1
    ;;
esac

while true; do
  read_state
  if [ "$state" != "ONLINE" ]; then
    echo "FATAL: $POOL is \${state:-not imported}: $(cat /tmp/zpool-list.out)" >&2
    exit 1
  fi
  sleep 30
done
`.trim();
}

/**
 * A ZFS pool in RAM on liskov for CI workspaces whose writes would otherwise
 * wear the CI pool drive.
 *
 * A privileged DaemonSet creates it at boot, the same way `cpu-power-cap.ts`
 * applies host settings, because Talos has no machine-configuration path for
 * it: liskov's kernel is built without zram or the RAM block device, Talos
 * loads only modules signed at its own build, and user volumes are disk,
 * partition or directory backed. The pool therefore lives on a sparse file in
 * a tmpfs, using the host's own `zpool` (the one matching the loaded ZFS
 * module) through `chroot`, as the OpenEBS node plugin does.
 *
 * The pool's pages belong to no container, so kubelet and Kueue cannot see
 * them. The pod requests the budget's `ramPool` memory instead, and
 * `ci-admission-budget.json` takes the same amount off the CI compute quota,
 * so the node's requests still fit its allocatable memory. The limit sits
 * above the tmpfs size: should the kernel charge the pages to this container
 * after all, it is never killed for holding them.
 */
export function createCiRamPool(chart: Chart) {
  const serviceAccount = new ServiceAccount(chart, `${NAME}-service-account`, {
    metadata: { name: NAME, namespace: NODE_TUNING_NAMESPACE },
  });

  const daemonSet = new DaemonSet(chart, `${NAME}-daemonset`, {
    metadata: {
      name: NAME,
      namespace: NODE_TUNING_NAMESPACE,
      labels: { app: NAME },
      annotations: {
        "ignore-check.kube-linter.io/sensitive-host-mounts":
          "Required to run the host's zpool binary and mount the pool's tmpfs",
        "ignore-check.kube-linter.io/privileged-container":
          "Required to mount tmpfs and create a ZFS pool",
        "ignore-check.kube-linter.io/privilege-escalation-container":
          "Required when privileged is true",
        "ignore-check.kube-linter.io/run-as-non-root":
          "Required to create a ZFS pool",
        "ignore-check.kube-linter.io/no-read-only-root-fs":
          "Required for shell scratch state",
      },
    },
    serviceAccount,
    automountServiceAccountToken: false,
    securityContext: { ensureNonRoot: false, fsGroup: 0 },
  });
  daemonSet.scheduling.attract(
    Node.labeled(NodeLabelQuery.is("kubernetes.io/hostname", CI_NODE_HOSTNAME)),
  );
  daemonSet.scheduling.tolerate(ciNodeTaintedNode());
  ApiObject.of(daemonSet).addJsonPatch(
    JsonPatch.add(
      "/spec/template/spec/priorityClassName",
      INFRASTRUCTURE_PRIORITY,
    ),
  );

  const container = daemonSet.addContainer({
    name: NAME,
    image: `docker.io/alpine:${versions["library/alpine"]}`,
    command: ["/bin/sh"],
    args: ["-c", ciRamPoolScript()],
    liveness: Probe.fromCommand(
      [
        "sh",
        "-c",
        `[ "$(${ZPOOL} list -H -o health ${CI_RAM_POOL})" = ONLINE ]`,
      ],
      {
        initialDelaySeconds: Duration.seconds(60),
        periodSeconds: Duration.seconds(60),
        timeoutSeconds: Duration.seconds(20),
        failureThreshold: 3,
      },
    ),
    resources: {
      cpu: { request: Cpu.millis(10), limit: Cpu.millis(200) },
      memory: {
        request: Size.gibibytes(ciRamPoolMemoryGib()),
        limit: Size.gibibytes(CI_RAM_POOL_TMPFS_GIB + 1),
      },
    },
    securityContext: {
      privileged: true,
      allowPrivilegeEscalation: true,
      ensureNonRoot: false,
      readOnlyRootFilesystem: false,
      user: 0,
      group: 0,
      // The runtime runs a privileged container unconfined; the profile still
      // states the intent, and its mount and chroot rules need only
      // CAP_SYS_ADMIN and CAP_SYS_CHROOT, which a privileged container holds.
      seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
    },
  });

  const hostRoot = Volume.fromHostPath(
    chart,
    `${NAME}-host-root`,
    `${NAME}-host-root`,
    { path: "/" },
  );
  daemonSet.addVolume(hostRoot);
  container.mount(HOST_ROOT, hostRoot, { readOnly: false });

  // It runs host commands and nothing else: no connection in either
  // direction. Egress keeps DNS only, which every policed pod is given.
  new KubeNetworkPolicy(chart, `${NAME}-netpol`, {
    metadata: { name: `${NAME}-netpol`, namespace: NODE_TUNING_NAMESPACE },
    spec: {
      podSelector: { matchLabels: daemonSet.matchLabels },
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [dnsEgressRule()],
    },
  });

  return { serviceAccount, daemonSet };
}
