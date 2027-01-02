import type { Chart } from "cdk8s";
import { ApiObject, Duration, JsonPatch, Size } from "cdk8s";
import {
  Cpu,
  DaemonSet,
  HostPathVolumeType,
  MountPropagation,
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
import { CI_RAM_POOL_PRIORITY } from "@shepherdjerred/homelab/cdk8s/src/misc/priority-classes.ts";
import { CI_ADMISSION_BUDGET } from "@shepherdjerred/homelab/cdk8s/src/misc/woodpecker.ts";
import {
  KubeNetworkPolicy,
  KubeRole,
  KubeRoleBinding,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  dnsEgressRule,
  kubernetesApiEgressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { NODE_TUNING_NAMESPACE } from "@shepherdjerred/homelab/cdk8s/src/resources/cpu-power-cap.ts";
import {
  CI_RAM_GOLDEN_CONFIG_MAP,
  CI_RAM_POOL_STATUS_DIR,
  CI_RAM_POOL_STATUS_PATH,
  CI_RAM_ROUTE_HEARTBEAT_MAX_AGE_SECONDS,
  CI_RAM_ROUTE_HEARTBEAT_PATH,
  CI_WORKSPACE_ROUTE_CONFIG_MAP,
  workspaceRoutePublisherScript,
} from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/workspace-route.ts";
import { CI_WORKSPACE_GOLDEN_CONFIG_MAP } from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/workspace-clone-policy.ts";
import { WOODPECKER_CI_NAMESPACE } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/ci/woodpecker-credentials.ts";
import { kubectlScriptContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/kubectl-script-container.ts";
import {
  CI_RAM_POOL,
  CI_RAM_POOL_COMPRESSION,
  ZFS_SELINUX_MOUNT_OPTION,
} from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";

const GIB = 1024 ** 3;

/**
 * Bytes ZFS may allocate: the size of the sparse file the pool lives on. The
 * file only takes memory for the blocks ZFS has written and not yet freed;
 * `autotrim` punches freed blocks back out of it.
 *
 * The file is deliberately larger than the pool's memory reservation
 * (`ramPool`, 13Gi, in `ci-admission-budget.json`). Neither way of making the
 * two agree works, by the spike's sizing model at zstd-1 and ashift 12:
 *
 * - A file of the reservation plus a margin. ZFS LocalPV's CSI capacity
 *   tracking admits a 12Gi workspace claim only while the pool reports 12 GiB
 *   free, and the golden workspace with its retained snapshot holds about
 *   6.1 GiB. A 14 or 15 GiB file leaves 7.9 or 8.9 GiB free and admits no
 *   workspace at all; a single one needs 18.1 GiB.
 * - A reservation of the whole 24 GiB file. liskov's budget already states
 *   8.25Gi of memory overcommit to run three verify pods beside a 13Gi pool;
 *   24Gi would raise that to 19.25Gi, more than the CI reserves' share of the
 *   node could absorb.
 *
 * The reservation is sized just above the measured p90 occupancy instead
 * (12.3 GiB: the golden, two verifies and the smaller lanes), and
 * `CIRamPoolOverReservation` reports a pool that holds more than it for long.
 */
export const CI_RAM_POOL_VDEV_GIB = 24;
/**
 * The tmpfs holding the vdev file is 1 GiB larger than the file. ZFS runs out
 * of space, and returns ENOSPC to the writer, before tmpfs could refuse one of
 * ZFS's own vdev writes and fault the pool. That holds only on a tmpfs of this
 * size, so the script checks the mounted tmpfs's size before it creates or
 * imports anything on it.
 */
export const CI_RAM_POOL_TMPFS_GIB = CI_RAM_POOL_VDEV_GIB + 1;
/** The tmpfs's size as the kernel lists it in a mount table, in KiB. */
const CI_RAM_POOL_TMPFS_KIB = CI_RAM_POOL_TMPFS_GIB * 1024 * 1024;
/**
 * 4 KiB sectors, the tmpfs page size. Every ZFS block then owns whole pages,
 * so a freed block's pages can be trimmed back out of the file; a freed
 * 512-byte block at ashift 9 shares its page with live data and cannot give it
 * back.
 */
export const CI_RAM_POOL_ASHIFT = 12;
/**
 * Where the pool's tmpfs is mounted, as a path on the host. Talos creates the
 * directory at boot from the `ci-ram-pool` user volume
 * (`src/talos/liskov/patches/ci-ram-pool-volume.yaml`); nothing in the pod can,
 * because kubelet sees `/var/mnt` read-only.
 */
export const CI_RAM_POOL_DIR = "/var/mnt/ci-ram-pool";
/**
 * The same directory inside the pod: its own Bidirectional mount, outside
 * `/host`, so a tmpfs mounted here propagates to the host.
 */
export const CI_RAM_POOL_MOUNT = "/ci-ram-pool";

const NAME = "ci-ram-pool";
const HOST_ROOT = "/host";
/** Where kubectl's in-cluster configuration looks for the token and CA. */
const SERVICE_ACCOUNT_DIR = "/var/run/secrets/kubernetes.io/serviceaccount";
const ROUTE_TOKEN_VOLUME = `${NAME}-route-token`;
const zpool = (hostRoot: string) => `chroot ${hostRoot} /usr/local/sbin/zpool`;
const zfs = (hostRoot: string) => `chroot ${hostRoot} /usr/local/sbin/zfs`;
const ZPOOL = zpool(HOST_ROOT);

/** The pool's reserved memory, from the CI admission budget it is carved from. */
export function ciRamPoolMemoryGib(): number {
  const match = /^(\d+)Gi$/u.exec(CI_ADMISSION_BUDGET.ramPool.memory);
  if (match?.[1] === undefined)
    throw new Error(
      `ramPool.memory must be whole Gi: ${CI_ADMISSION_BUDGET.ramPool.memory}`,
    );
  return Number(match[1]);
}

/**
 * Where the script finds the host's root (and, under it, PID 1's mount table),
 * its own mount table, the pool directory's mount in the pod, and where it
 * publishes the pool's status; tests substitute all four.
 */
export type CiRamPoolScriptPaths = {
  hostRoot: string;
  mounts: string;
  mount: string;
  statusDir: string;
};
const SCRIPT_PATHS: CiRamPoolScriptPaths = {
  hostRoot: HOST_ROOT,
  mounts: "/proc/mounts",
  mount: CI_RAM_POOL_MOUNT,
  statusDir: CI_RAM_POOL_STATUS_DIR,
};

/**
 * Brings the pool to ONLINE from whatever a container restart, an export or a
 * reboot left behind, and never destroys anything:
 *
 * - imported and ONLINE: left as it is;
 * - imported in any other state: its status is logged and the script fails;
 * - not imported, tmpfs mounted, vdev present: the pool is imported from it;
 * - not imported, tmpfs mounted, no vdev: the vdev and pool are created;
 * - no tmpfs: the directory must be empty, then the tmpfs, vdev and pool are
 *   created.
 *
 * A tmpfs it did not mount itself is used only when it is this pool's: 25 GiB
 * and without transparent huge pages. A smaller one (a leftover from a test,
 * or another tool's) would take the 24 GiB sparse vdev and fault the pool
 * with ENOSPC under load. A vdev that does not import, such as a destroyed
 * pool's, and stray files beside a missing vdev also fail the script. None of
 * these can be fixed from a pod (see `createCiRamPool`), so the script names
 * the runbook and stops.
 *
 * Before it imports or creates the pool it requires the tmpfs in PID 1's mount
 * table, the host's init mount namespace, where ZFS resolves the vdev. A tmpfs
 * that stayed in the pod's own namespace fails the script before any `zpool`
 * call.
 */
export function ciRamPoolReconcileScript(
  paths: CiRamPoolScriptPaths = SCRIPT_PATHS,
): string {
  const zpoolCommand = zpool(paths.hostRoot);
  const zfsCommand = zfs(paths.hostRoot);
  const statusPath = CI_RAM_POOL_STATUS_PATH.replace(
    CI_RAM_POOL_STATUS_DIR,
    paths.statusDir,
  );
  return `
set -eu

POOL="${CI_RAM_POOL}"
# The pool's directory as the host, ZFS's own kernel threads and chroot see it.
DIR="${CI_RAM_POOL_DIR}"
# The same directory in this container: a Bidirectional hostPath mount outside
# the read-only host root, so a tmpfs mounted here is mounted on the host too.
MOUNT="${paths.mount}"
# PID 1's mount table: the host's init mount namespace.
HOST_MOUNTINFO="${paths.hostRoot}/proc/1/mountinfo"

# Sets state to the pool's health, or to "" when it is not imported. zpool's
# own message for a missing pool stays in /tmp for the logs that follow.
read_state() {
  if ${zpoolCommand} list -H -o name "$POOL" >/tmp/zpool-list.out 2>&1; then
    state="$(${zpoolCommand} list -H -o health "$POOL")"
  else
    state=""
  fi
}

# Publishes "<health> <guid> <available bytes> <epoch seconds> <resident
# bytes> <allocated bytes>" for the route publisher beside this container; a
# missing pool reads as MISSING. Resident bytes are the tmpfs's used pages: the
# memory the pool holds, which ZFS's own accounting undercounts until freed
# blocks are trimmed. Allocated bytes are that accounting, so resident minus
# allocated is the freed space still holding memory, which Temporal's CI
# maintenance coordinator trims.
write_status() {
  # A consumer waiting for post-trim bytes needs the start of this reading.
  status_at="$(date +%s)"
  guid="-"
  free="0" resident="0" alloc="0"
  if [ "$state" = "ONLINE" ]; then
    guid="$(${zpoolCommand} get -Hp -o value guid "$POOL")"
    free="$(${zfsCommand} get -Hp -o value available "$POOL")"
    resident_kib="$(df -Pk "$MOUNT" | awk 'NR == 2 { print $3 }')"
    case "$resident_kib" in
      "" | *[!0-9]*)
        echo "FATAL: cannot read the used space of the tmpfs at $MOUNT: '$resident_kib'" >&2
        exit 1
        ;;
    esac
    resident="$((resident_kib * 1024))"
    alloc="$(${zpoolCommand} get -Hp -o value allocated "$POOL")"
    case "$alloc" in
      "" | *[!0-9]*)
        echo "FATAL: cannot read the allocated bytes of $POOL: '$alloc'" >&2
        exit 1
        ;;
    esac
  fi
  printf '%s %s %s %s %s %s\\n' "\${state:-MISSING}" "$guid" "$free" "$status_at" "$resident" "$alloc" > "${statusPath}.tmp"
  mv "${statusPath}.tmp" "${statusPath}"
}

# The pool's status, for the logs, before the script fails on it.
log_status() {
  if ! ${zpoolCommand} status "$POOL" >&2; then
    echo "zpool status $POOL failed as well" >&2
  fi
}

tmpfs_mounted() {
  awk -v m="$MOUNT" '$2 == m && $3 == "tmpfs" { found = 1 } END { exit !found }' "${paths.mounts}"
}

RUNBOOK="packages/homelab/src/talos/liskov/README.md, Remove a leftover tmpfs"

# Fails unless the tmpfs here is this pool's: the kernel lists its size in
# KiB, and lists huge= only when it is not never.
require_pool_tmpfs() {
  options="$(awk -v m="$MOUNT" '$2 == m && $3 == "tmpfs" { o = $4 } END { print o }' "${paths.mounts}")"
  case ",$options," in
    *",size=${String(CI_RAM_POOL_TMPFS_KIB)}k,"*) ;;
    *)
      echo "FATAL: the tmpfs at $DIR is not this pool's: its options are '$options', not size=${String(CI_RAM_POOL_TMPFS_KIB)}k. A ${String(CI_RAM_POOL_VDEV_GIB)} GiB vdev on it could fault the pool. No pod can unmount it from the host; see $RUNBOOK." >&2
      exit 1
      ;;
  esac
  case ",$options," in
    *",huge="*)
      echo "FATAL: the tmpfs at $DIR uses transparent huge pages ('$options'), so freed blocks cannot be trimmed back out of it; see $RUNBOOK." >&2
      exit 1
      ;;
  esac
}

# Fails unless the host's init namespace has a tmpfs at $DIR. mountinfo puts
# the mount point in field 5 and the filesystem type after the "-" separator.
require_host_tmpfs() {
  if ! awk -v d="$DIR" '$5 == d { for (i = 7; i < NF; i++) if ($i == "-") { if ($(i + 1) == "tmpfs") found = 1; break } } END { exit !found }' "$HOST_MOUNTINFO"; then
    echo "FATAL: no tmpfs at $DIR in $HOST_MOUNTINFO: the pod's tmpfs did not propagate to the host, where ZFS opens the vdev. Check the ci-ram-pool user volume and the pod's Bidirectional mount; packages/homelab/src/talos/liskov/README.md, RAM workspace pool." >&2
    exit 1
  fi
}

create_pool() {
  require_host_tmpfs
  require_pool_tmpfs
  truncate -s ${String(CI_RAM_POOL_VDEV_GIB * GIB)} "$MOUNT/vdev"
  ${zpoolCommand} create \\
    -o ashift=${String(CI_RAM_POOL_ASHIFT)} -o autotrim=on -o cachefile=none -o failmode=continue \\
    -O compression=${CI_RAM_POOL_COMPRESSION} -O primarycache=metadata \\
    -O sync=disabled -O atime=off -O canmount=off -O mountpoint=none \\
    "$POOL" "$DIR/vdev"
  echo "Created $POOL: ${String(CI_RAM_POOL_VDEV_GIB)} GiB sparse vdev on a ${String(CI_RAM_POOL_TMPFS_GIB)} GiB tmpfs"
}

reconcile() {
  read_state
  case "$state" in
    ONLINE)
      echo "$POOL is already ONLINE; leaving it as it is"
      return 0
      ;;
    "") ;;
    *)
      log_status
      write_status
      echo "FATAL: $POOL is $state. It is never destroyed automatically; follow the RAM workspace pool runbook." >&2
      exit 1
      ;;
  esac

  if tmpfs_mounted; then
    require_pool_tmpfs
    if [ -e "$MOUNT/vdev" ]; then
      # The tmpfs and its vdev outlived the pool's import (an export).
      require_host_tmpfs
      if ! ${zpoolCommand} import -d "$DIR" -o cachefile=none "$POOL"; then
        echo "FATAL: the vdev in $DIR does not import as $POOL: it is a destroyed pool's or another pool's. It is never removed automatically; see $RUNBOOK." >&2
        exit 1
      fi
      echo "Imported $POOL from the vdev already in $DIR"
    else
      if [ -n "$(ls -A "$MOUNT")" ]; then
        echo "FATAL: the tmpfs at $DIR has no vdev but holds other files, which would take memory beside the pool; inspect them before removing anything (see $RUNBOOK)." >&2
        exit 1
      fi
      create_pool
    fi
  else
    if [ -n "$(ls -A "$MOUNT")" ]; then
      echo "FATAL: $DIR is not empty but has no tmpfs and $POOL is not imported; inspect it before removing anything (packages/homelab/src/talos/liskov/README.md, RAM workspace pool)." >&2
      exit 1
    fi
    mount -t tmpfs -o "size=${String(CI_RAM_POOL_TMPFS_GIB * GIB)},mode=0700,huge=never,${ZFS_SELINUX_MOUNT_OPTION}" ${NAME} "$MOUNT"
    create_pool
  fi

  read_state
  if [ "$state" != "ONLINE" ]; then
    log_status
    write_status
    echo "FATAL: $POOL is \${state:-not imported} after reconciling: $(cat /tmp/zpool-list.out)" >&2
    exit 1
  fi
}

mkdir -p "${paths.statusDir}"
reconcile
`.trim();
}

/**
 * Reconciles the pool, then exits non-zero the moment it is anything but
 * ONLINE, so the restarted container reconciles again.
 */
export function ciRamPoolScript(): string {
  return `${ciRamPoolReconcileScript()}

while true; do
  read_state
  write_status
  if [ "$state" != "ONLINE" ]; then
    echo "FATAL: $POOL is \${state:-not imported}: $(cat /tmp/zpool-list.out)" >&2
    exit 1
  fi
  sleep 15
done`;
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
 * ZFS opens a file vdev from its own kernel threads, which resolve the path in
 * the host's mount namespace, not this container's. The mounts are shaped so
 * the tmpfs is the host's mount and nothing else in the pod is:
 *
 * - `CI_RAM_POOL_DIR` already exists: Talos creates it from the `ci-ram-pool`
 *   user volume. kubelet sees `/var/mnt` read-only, so `DirectoryOrCreate`
 *   fails there; the hostPath type is `Directory`, which fails loudly
 *   (`FailedMount`) when the user volume is missing.
 * - The directory is a Bidirectional mount at `CI_RAM_POOL_MOUNT`, outside
 *   `/host`. containerd resolves the bind in the host namespace, where `/var`
 *   is shared, so the tmpfs mounted on it propagates to the host: ZFS can
 *   reopen the vdev at any time, and the tmpfs outlives the pod until liskov
 *   reboots. It cannot be mounted under `/host` instead: that view is
 *   read-only and HostToContainer, so a tmpfs mounted there would stay in the
 *   pod. The host's tmpfs is still visible at `/host${CI_RAM_POOL_DIR}`
 *   through that propagation.
 * - The host holds the tmpfs twice: on the user volume's bind, and, through
 *   `/var`'s shared peer group, a copy tucked under that bind. A pod started
 *   after the tmpfs exists is given a bind of the tmpfs itself, so its
 *   `umount` drops only its own bind. One `umount` in the host's mount
 *   namespace removes both copies; the liskov README has the runbook. The
 *   script therefore never unmounts, and it fails rather than build on a
 *   tmpfs that is not this pool's.
 * - `/host` is the host root, read-only and HostToContainer, as the OpenEBS
 *   node plugin mounts it. `chroot /host` runs the host's `zpool` (the one
 *   matching the loaded module) and sees the tmpfs at `CI_RAM_POOL_DIR` through
 *   slave propagation. Host unmounts propagate in too, so the pod never pins a
 *   stale copy of a CI workspace mount that `zfs destroy` would find busy.
 *   With `cachefile=none`, `zpool` writes nothing under `/host`.
 *
 * Before touching ZFS, the script requires the tmpfs in PID 1's mount table
 * rather than assuming the propagation worked.
 *
 * The pool's pages belong to no container, so kubelet and Kueue cannot see
 * them: ZFS writes the vdev from kernel threads, which charge the root cgroup
 * (measured on liskov: a 256 MiB write left the pod's cgroup at 5.4 MB with no
 * shmem). Any memory probe added to this pod must find the pod's own cgroup
 * through `/proc/1/cgroup`: in a privileged pod `/sys/fs/cgroup` is the
 * host's root cgroup. The pod requests the budget's `ramPool` memory instead, and
 * `ci-admission-budget.json` takes the same amount off the CI compute quota,
 * so the node's requests still fit its allocatable memory. The limit sits
 * above the tmpfs size: should the kernel charge the pages to this container
 * after all, it is never killed for holding them.
 *
 * The CI queues overcommit liskov's memory, so after a reboot CI pods can fill
 * the node before this pod schedules. Its priority class, `ci-ram-pool-reclaim`, lets
 * it preempt exactly the pods below it: Woodpecker's `ci-step` pods. A
 * preempted CI step fails its workflow, once, right after a reboot; Delivery's
 * stage Jobs and mc-sandbox pods (`batch-low`) and every service rank above
 * the pool and are never touched. If preemption cannot free its memory, the
 * pod stays Pending and `CIRamPoolUnavailable` fires, while the agents' boot
 * gate keeps CI running on NVMe.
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
    // Only the route publisher talks to the API; it alone mounts a token
    // (below), so the privileged pool container has none.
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
      CI_RAM_POOL_PRIORITY,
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

  // The host's root, for its `zpool` and PID 1's mount table: read-only, and
  // receiving the host's mounts and unmounts (see the doc comment).
  const hostRoot = Volume.fromHostPath(
    chart,
    `${NAME}-host-root`,
    `${NAME}-host-root`,
    { path: "/" },
  );
  daemonSet.addVolume(hostRoot);
  container.mount(HOST_ROOT, hostRoot, {
    readOnly: true,
    propagation: MountPropagation.HOST_TO_CONTAINER,
  });

  // The tmpfs's mount point, shared with the host. Talos creates the
  // directory; a missing one fails the mount rather than being created.
  const poolDir = Volume.fromHostPath(chart, `${NAME}-dir`, `${NAME}-dir`, {
    path: CI_RAM_POOL_DIR,
    type: HostPathVolumeType.DIRECTORY,
  });
  daemonSet.addVolume(poolDir);
  container.mount(CI_RAM_POOL_MOUNT, poolDir, {
    readOnly: false,
    propagation: MountPropagation.BIDIRECTIONAL,
  });

  // The pool container writes the pool's status here; the publisher reads it.
  const status = Volume.fromEmptyDir(
    chart,
    `${NAME}-status`,
    `${NAME}-status`,
    {
      sizeLimit: Size.mebibytes(1),
    },
  );
  container.mount(CI_RAM_POOL_STATUS_DIR, status);

  // Publishes the workspace route (workspace-route.ts) from the pool's status
  // and the golden ConfigMaps. Unprivileged: it only reads a file and talks to
  // the API.
  const publisherProps = kubectlScriptContainer(
    `${NAME}-route`,
    workspaceRoutePublisherScript(ciRamPoolMemoryGib() * GIB),
  );
  const publisher = daemonSet.addContainer({
    ...publisherProps,
    securityContext: {
      ...publisherProps.securityContext,
      allowPrivilegeEscalation: false,
      seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
    },
    // Restarted when it stops publishing: a hung API call, or a loop that died
    // without exiting. Every kubectl call is bounded at 10 seconds.
    liveness: Probe.fromCommand(
      [
        "bash",
        "-c",
        `beat="$(cat ${CI_RAM_ROUTE_HEARTBEAT_PATH})" && (( $(date +%s) - beat < ${String(CI_RAM_ROUTE_HEARTBEAT_MAX_AGE_SECONDS)} ))`,
      ],
      {
        initialDelaySeconds: Duration.seconds(60),
        periodSeconds: Duration.seconds(20),
        timeoutSeconds: Duration.seconds(5),
        failureThreshold: 2,
      },
    ),
  });
  publisher.mount(CI_RAM_POOL_STATUS_DIR, status, { readOnly: true });
  publisher.mount(
    "/tmp",
    Volume.fromEmptyDir(chart, `${NAME}-route-tmp`, `${NAME}-route-tmp`, {
      sizeLimit: Size.mebibytes(64),
    }),
  );
  // The publisher's own token, the CA it verifies the API with, at the path
  // kubectl's in-cluster configuration reads.
  ApiObject.of(daemonSet).addJsonPatch(
    JsonPatch.add("/spec/template/spec/volumes/-", {
      name: ROUTE_TOKEN_VOLUME,
      projected: {
        defaultMode: 0o444,
        sources: [
          { serviceAccountToken: { path: "token", expirationSeconds: 3607 } },
          {
            configMap: {
              name: "kube-root-ca.crt",
              items: [{ key: "ca.crt", path: "ca.crt" }],
            },
          },
        ],
      },
    }),
    JsonPatch.add("/spec/template/spec/containers/1/volumeMounts/-", {
      name: ROUTE_TOKEN_VOLUME,
      mountPath: SERVICE_ACCOUNT_DIR,
      readOnly: true,
    }),
  );

  // Reads both golden ConfigMaps and server-side applies the route. Creating
  // a ConfigMap cannot be limited by name; reading and patching can.
  new KubeRole(chart, `${NAME}-route-role`, {
    metadata: { name: `${NAME}-route`, namespace: WOODPECKER_CI_NAMESPACE },
    rules: [
      { apiGroups: [""], resources: ["configmaps"], verbs: ["create"] },
      {
        apiGroups: [""],
        resources: ["configmaps"],
        resourceNames: [CI_WORKSPACE_ROUTE_CONFIG_MAP],
        verbs: ["get", "patch"],
      },
      {
        apiGroups: [""],
        resources: ["configmaps"],
        resourceNames: [
          CI_WORKSPACE_GOLDEN_CONFIG_MAP,
          CI_RAM_GOLDEN_CONFIG_MAP,
        ],
        verbs: ["get"],
      },
    ],
  });
  new KubeRoleBinding(chart, `${NAME}-route-role-binding`, {
    metadata: { name: `${NAME}-route`, namespace: WOODPECKER_CI_NAMESPACE },
    roleRef: {
      apiGroup: "rbac.authorization.k8s.io",
      kind: "Role",
      name: `${NAME}-route`,
    },
    subjects: [
      {
        kind: "ServiceAccount",
        name: serviceAccount.name,
        namespace: NODE_TUNING_NAMESPACE,
      },
    ],
  });

  // No inbound connections. Egress: DNS, which every policed pod is given,
  // and the Kubernetes API for the route publisher.
  new KubeNetworkPolicy(chart, `${NAME}-netpol`, {
    metadata: { name: `${NAME}-netpol`, namespace: NODE_TUNING_NAMESPACE },
    spec: {
      podSelector: { matchLabels: daemonSet.matchLabels },
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [dnsEgressRule(), kubernetesApiEgressRule()],
    },
  });

  return { serviceAccount, daemonSet };
}
