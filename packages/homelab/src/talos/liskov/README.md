# liskov — CI-only worker node

Ryzen 9950X (105W eco in BIOS) · 128GB DDR5-5600 · 990 Pro 1TB (OS) +
990 Pro 2TB (`zfspv-pool-nvme` CI cache pool) · ASUS PRIME B650-PLUS WiFi ·
SecureBoot Talos, schematic in `image.yaml`.

The node exists to isolate the CI and production failure domains. Apply the
`ci=only:NoSchedule`
taint through the cluster API after the worker joins; Kubernetes' default
NodeRestriction admission plugin prevents a worker identity from setting its
own taints. The K8s side of the contract lives in `src/cdk8s/src/misc/nodes.ts`.

## Patches

| File                              | What                                                 | Delta vs torvalds                                                                                                                       |
| --------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `patches/image.yaml`              | install pin, disk serial, hostname, ZFS params       | AMD schematic; no RAPL caps (105W eco in BIOS is the AMD equivalent); ZFS dirty-data and txg module parameters (see "SSD write tuning") |
| `patches/kubelet.yaml`            | reservations, eviction, pids cap, cgroup enforcement | systemReserved 24Gi (torvalds: 18Gi), kubeReserved 4Gi (no etcd)                                                                        |
| `patches/sysctls.yaml`            | kptr_restrict, panic_on_rcu_stall, vm.dirty_*        | adds page-cache writeback tuning for the disposable OS disk (see "SSD write tuning")                                                    |
| `patches/watchdog.yaml`           | hardware watchdog                                    | `sp5100_tco` (AMD) instead of `iTCO_wdt` — **live-verify before arming, see file**                                                      |
| `patches/certsans.yaml`           | Talos API certificate SANs                           | adds Liskov's canonical Tailscale FQDN                                                                                                  |
| `patches/ci-ram-pool-volume.yaml` | `/var/mnt/ci-ram-pool` directory user volume         | liskov only: the RAM workspace pool's mount point (see "RAM workspace pool volume"); validated against Talos 1.14.7                     |

Tailscale: create a real `patches/tailscale.yaml` from
`patches/tailscale.example.yaml` with a fresh auth key (gitignored, never
committed).

## Join runbook

1. **SecureBoot enrollment** (BIOS): Secure Boot → OS Type "Windows UEFI
   mode", mode Custom, Key Management → Clear Secure Boot Keys (= setup
   mode). Boot the SecureBoot ISO and confirm the Talos auto-enroll prompt:
   `https://factory.talos.dev/image/<schematic-id>/v1.14.8/metal-amd64-secureboot.iso`
   (schematic id: see `patches/image.yaml`).
2. **Maintenance mode**: note the IP from the console, then
   `talosctl -n <ip> disks --insecure` → put the 990 Pro **1TB** serial into
   `patches/image.yaml` (`diskSelector.serial`) and commit.
3. **Generate + apply worker config** (needs the cluster secrets bundle):

   ```bash
   talosctl gen config --with-secrets secrets.yaml \
     --talos-version v1.14.8 \
     --kubernetes-version 1.37.3 \
     --output-types worker -o liskov-worker.yaml \
     torvalds https://192.168.1.81:6443 \
     --config-patch @patches/image.yaml \
     --config-patch @patches/certsans.yaml \
     --config-patch @patches/kubelet.yaml \
     --config-patch @patches/sysctls.yaml \
     --config-patch @patches/ci-ram-pool-volume.yaml \
     --config-patch @patches/tailscale.yaml
   talosctl apply-config --insecure -n <maintenance-ip> -f liskov-worker.yaml
   ```

   (`patches/watchdog.yaml` is deliberately excluded — apply it separately
   after the live verification steps in that file.)

4. **Verify join**: node `Ready`; `tailscale ping liskov.tailnet-1a49.ts.net`
   from an authorized management client; and record the intended Secure Boot
   state. A worker cannot proxy its own Talos request: manage Liskov through a
   control-plane endpoint only after tailnet policy permits that endpoint to
   reach Liskov TCP/50000.
5. **Isolate the node and create the cache pool** on the 2TB disk. Before this
   PR merges, temporarily add the `ci=only` toleration to the live OpenEBS
   zfs-localpv node DaemonSet, then taint liskov. The declarative toleration in
   this PR replaces the temporary patch at merge.

   ```bash
   ZFS_NODE_DS=openebs-zfs-localpv-node
   kubectl -n openebs get daemonset "$ZFS_NODE_DS" \
     -o jsonpath='{.spec.template.spec.tolerations}{"\n"}'
   kubectl -n openebs patch daemonset "$ZFS_NODE_DS" --type=json \
     -p='[{"op":"add","path":"/spec/template/spec/tolerations","value":[{"key":"ci","operator":"Equal","value":"only","effect":"NoSchedule"}]}]'
   kubectl -n openebs rollout status daemonset "$ZFS_NODE_DS" --timeout=5m
   kubectl taint node liskov ci=only:NoSchedule
   kubectl get node liskov -o jsonpath='{.spec.taints}{"\n"}'
   ```

   The OpenEBS node pod has host root and the Talos ZFS utilities, so create
   the pool through it — the same exec path the repo uses for every other
   on-node ZFS operation.

   ```bash
   NODE_POD=$(kubectl -n openebs get pod -l name=openebs-zfs-node \
     --field-selector spec.nodeName=liskov -o jsonpath='{.items[0].metadata.name}')

   # Confirm the 2TB serial (NEVER the 1TB OS disk) before touching it.
   talosctl -n liskov get disks -o yaml | yq \
     'select(.spec.serial == "<2TB-serial>") | .spec'

   # Create the pool: single vdev, same layout as torvalds (ashift=12, autotrim
   # on, atime off; no root-level compression — openebs sets per-dataset
   # compression via the zfs-ssd-lz4 class), except sync=disabled (below). The
   # by-id path pins the command to the exact 2TB drive by model+serial, so it
   # cannot hit the 1TB OS disk.
   kubectl -n openebs exec "$NODE_POD" -c openebs-zfs-plugin -- \
     chroot /host /usr/local/sbin/zpool create -f -o ashift=12 -o autotrim=on \
       -O atime=off -O compression=off -O mountpoint=none -O sync=disabled \
       zfspv-pool-nvme /dev/disk/by-id/nvme-Samsung_SSD_990_PRO_2TB_<serial>
   ```

   Same pool name as torvalds so the `zfs-ssd`/`zfs-ssd-lz4` storage classes
   work unchanged (WaitForFirstConsumer + the taint decide placement). If the
   node pod isn't up yet, wait for the openebs `zfsNode` DaemonSet pod to appear
   on liskov first.

   `sync=disabled` is liskov-only. Every dataset on this pool is a CI
   workspace or cache that CI rebuilds, so a crash may lose only the last few
   seconds of disposable writes, and the pool itself stays consistent. Without
   it, the ZFS intent log writes each fsync (test databases, package managers)
   to the SSD a second time, about 1.5 TiB a week. Never copy it to torvalds.
   The one exception is `woodpecker-codex-auth`, whose rotating refresh token
   must not roll back. After step 7 binds that claim, and whenever it is
   recreated, pin its dataset back to `standard`:

   ```bash
   CODEX_PV=$(kubectl -n woodpecker-ci get pvc woodpecker-codex-auth \
     -o jsonpath='{.spec.volumeName}')
   kubectl -n openebs exec "$NODE_POD" -c openebs-zfs-plugin -- \
     chroot /host /usr/local/sbin/zfs set sync=standard "zfspv-pool-nvme/$CODEX_PV"
   kubectl -n openebs exec "$NODE_POD" -c openebs-zfs-plugin -- \
     chroot /host /usr/local/sbin/zfs get -r -o name,value,source sync zfspv-pool-nvme
   ```

6. **Watchdog**: run the verification in `patches/watchdog.yaml`, then apply it.
7. **Reconcile CI placement** through the repository release workflow. The
   Woodpecker pipeline pins step and service pods to liskov, with the CI
   toleration and resource requests used by Kueue admission. Cache claims are
   declared in `src/cdk8s/src/resources/woodpecker/caches.ts`; inspect their
   node binding before running consumers.
8. **Confirm**: builds run on liskov (`kubectl get pods -n woodpecker-ci
   -o wide`), oversized workloads wait for Kueue admission, and the
   `kueue-system` application is Healthy. Confirm `buildkitd-cache-liskov` is
   bound on liskov and buildkitd is Ready. Grafana node dashboards show both
   nodes, with smartctl/nvme/zfs collector pods present on liskov.

## SSD write tuning

Both of liskov's drives are consumer 990 PROs (600 TBW for the 1 TB OS disk,
1,200 TBW for the 2 TB pool). On 2026-10-12 the OS disk was at 19% wear after
120 TB, taking 2.3 TB/day, 86% of it from CI step pods' writable layers; the
pool took 5.5 TB/day while workspace peaks summed to 2.9 TB/day. Most of the
difference is scratch that is written and deleted within seconds. Two patches
keep that scratch in RAM:

- `patches/sysctls.yaml`: `vm.dirty_expire_centisecs=6000` and
  `vm.dirty_writeback_centisecs=1500` for `/var` (xfs). Applies without a
  reboot (`apply-config --mode=no-reboot`).
- `patches/image.yaml`: `zfs_dirty_data_max=8 GiB`, `zfs_txg_timeout=30`,
  `zfs_trim_extent_bytes_min=4096`, and `zfs_trim_txg_batch=4` as
  `machine.sysfs` entries next to the ARC caps. Applies without a reboot.
  Do not use `kernel.modules[].parameters` for these: the zfs system
  extension loads the module before machined applies module parameters, and
  a reboot with that form (2026-10-12) left both values at their defaults.
  `zfs_dirty_data_max_max` stays at its 4 GiB load-time default; it only
  clamps the initial value and does not limit a later sysfs write. The trim
  tunables match `zfspv-pool-ram`'s 4 KiB (`ashift=12`) tmpfs pages and cut
  `autotrim` batching from `32 × 30s = 16 min` down to `4 × 30s = 2 min`
  (`AI-2019`).

Treat any `apply-config` on liskov as a possible CI disruption, not only a
reboot: on 2026-10-12 a `--mode=no-reboot` apply that changed
`kernel.modules` restarted containerd, cri and the kubelet (Talos service
last-change times matched the apply). Check `toolkit ci load`, apply between
pipelines, and restart any pipeline that ends `killed` with
`toolkit woodpecker pipeline start <repo> <number>`.

Coupling: dirty data is counted inside the ARC, so the 8 GiB budget lives
under the 16 GiB `zfs_arc_max` and adds nothing to the kubelet's 24Gi
`systemReserved`. Raising the dirty budget further means raising `zfs_arc_max`
and `systemReserved` in lockstep, and lowering `computeQuota.memory` in
`src/cdk8s/src/misc/ci-admission-budget.json` by the same amount: the Kueue
quotas (71Gi, including Delivery's 8Gi reserve) plus about 7Gi of requests resident outside Kueue (buildkitd's 5Gi, the agents, node daemons) and the RAM workspace pool's 13Gi already sit within ~0.5Gi of the ~91.5Gi
allocatable. Canaries: `ZfsArcHitRateLow` (cache squeezed), `ZfsAnonDataHigh`
(now 12 GiB), `LiskovMemoryAvailableLow`.

The 8 GiB dirty budget is per pool, and the note above assumes one hot pool.
The RAM workspace pool (below) has its own: its txgs sync to memory quickly,
so expect about 1.6 to 2 GiB more transient dirty data in the ARC while both
pools take writes. Watch `ZfsAnonDataHigh` and `ZfsArcHitRateLow` after it
rolls out. Its zstd-1 compression also runs in kernel threads, outside Kueue's
CPU accounting.

Verify after applying, through the OpenEBS node pod on liskov (read-only):

```bash
NODE_POD=$(kubectl -n openebs get pod -l name=openebs-zfs-node \
  --field-selector spec.nodeName=liskov -o jsonpath='{.items[0].metadata.name}')
kubectl -n openebs exec "$NODE_POD" -c openebs-zfs-plugin -- sh -c \
  'cat /host/proc/sys/vm/dirty_expire_centisecs /host/proc/sys/vm/dirty_writeback_centisecs;
   for p in zfs_dirty_data_max zfs_txg_timeout zfs_arc_max zfs_trim_extent_bytes_min zfs_trim_txg_batch; do
     printf "%s=" $p; cat /host/sys/module/zfs/parameters/$p; done;
   tail -20 /host/proc/spl/kstat/zfs/zfspv-pool-nvme/txgs'
talosctl -n liskov -e <control-plane-endpoint> get kernelparamstatuses | grep -E 'dirty|txg|trim'
```

Expected: `6000 1500`, `zfs_dirty_data_max=8589934592`, `zfs_txg_timeout=30`,
`zfs_trim_extent_bytes_min=4096`, `zfs_trim_txg_batch=4`, and each
`KernelParamStatus` row reporting the new value as current.

Then check the projected daily write rate per device with
`rate(nvme_data_units_written_total{node="liskov"}[1h]) * 512000 * 86400`
under normal CI load; the targets are under 0.3 TB/day on `nvme0n1` and under
2.5 TB/day on `nvme1n1`.

## Memory budget

Prometheus slab/ARC data supports the 24Gi `systemReserved` value. Kubernetes
currently reports approximately 91.5Gi of allocatable memory on liskov. CI pods
are admitted by Kueue against the budget in
`src/cdk8s/src/misc/ci-admission-budget.json` (70.5Gi memory / 26 CPU), beside Delivery's separate 8Gi / 2 CPU Job reserve, and the
Woodpecker agent's workflow cap is the count backstop. The RAM workspace pool
(below) holds its workspaces outside every container. Its pod reserves the
`ramPool` memory (13Gi, just above the pool's measured p90 occupancy of 12.3 GiB).
Every queue full, the resident requests and that reservation together exceed
the allocatable memory by the budget's stated 8.25Gi overcommit, so a pod
Kueue admits can wait in the scheduler while the reserves are busy;
`CIRamPoolOverReservation` reports a pool that holds more than its reservation
for 15 minutes. Keep watching liskov's
available-memory and eviction signals before raising either limit; see
[Why CI jobs queue instead of failing](../../../../docs/wiki/src/content/docs/explanation/homelab/ci-admission.md).

**Applied**: reconciled live on 2026-08-29 with an exact Talos 1.13.9 client via
`apply-config --mode=try`, followed by `--mode=no-reboot` confirmation. Effective
kubelet configuration reported `systemReserved.memory: 24Gi`,
`imageMaximumGCAge: 720h0m0s`, and image-GC thresholds `70/60`;
`/sys/fs/cgroup/system/memory.max` was exactly 24 GiB, allocatable memory rose
from `87546876Ki` to `95935484Ki` (+8 GiB), all Talos services remained running,
and the node stayed Ready with no pressure condition.

Direct Talos API access to liskov TCP/50000 may be unavailable from a client
even while Kubernetes and Prometheus remain healthy. When management-path
policy permits it, verify the Talos-only cgroup state through a control-plane
endpoint:

```bash
talosctl -n liskov read /sys/fs/cgroup/system/memory.max
talosctl -n liskov read /sys/fs/cgroup/system/memory.peak
talosctl -n liskov read /sys/fs/cgroup/podruntime/memory.max
talosctl -n liskov read /sys/fs/cgroup/podruntime/memory.peak
```

## RAM workspace pool volume

`patches/ci-ram-pool-volume.yaml` declares the `ci-ram-pool` user volume with
`volumeType: directory`. Talos creates the directory `/var/mnt/ci-ram-pool` on
EPHEMERAL at every boot; it is empty and holds nothing on disk. It is the
mount point for the RAM workspace pool's tmpfs (`zfspv-pool-ram`). kubelet sees
`/var/mnt` read-only, so a pod cannot create the directory itself: a
`DirectoryOrCreate` hostPath fails with `FailedMount … read-only file system`.
The pool's pod mounts it as hostPath `Directory`, so it fails loudly on a node
without this volume. The patch was validated against Talos 1.14.7.

### Apply the user volume

The volume must be on liskov before the pool's DaemonSet rolls out. Apply it
with the same discipline as any liskov `apply-config` (see "SSD write
tuning"): check `toolkit ci load`, apply between pipelines, and treat the apply
as a possible CI disruption.

```bash
# Changed lines only: the diff's context comes from the live config, which
# holds secrets such as the Tailscale auth key.
talosctl -n liskov -e <control-plane-endpoint> patch machineconfig \
  --patch @packages/homelab/src/talos/liskov/patches/ci-ram-pool-volume.yaml \
  --mode=no-reboot --dry-run 2>&1 | grep -E '^(\+[^+]|-[^-])'
# Expected: only the added UserVolumeConfig lines (+apiVersion, +kind, +name, +volumeType).
talosctl -n liskov -e <control-plane-endpoint> patch machineconfig \
  --patch @packages/homelab/src/talos/liskov/patches/ci-ram-pool-volume.yaml \
  --mode=no-reboot
talosctl -n liskov -e <control-plane-endpoint> get volumestatus | grep ci-ram-pool
talosctl -n liskov -e <control-plane-endpoint> ls -l /var/mnt
talosctl -n liskov -e <control-plane-endpoint> get services   # containerd, cri and kubelet last-change times
```

Expected: the `ci-ram-pool` volume `ready`, and the `ci-ram-pool` directory
under `/var/mnt`. If a service restarted, restart any pipeline that ended
`killed` with `toolkit woodpecker pipeline start <repo> <number>`.

## RAM workspace pool

`zfspv-pool-ram` is a ZFS pool in memory for CI workspaces whose writes would
otherwise wear the pool drive. The `ci-ram-pool` DaemonSet in `node-tuning`
(`src/cdk8s/src/resources/ci-ram-pool.ts`) creates it when it is not imported:
a 25 GiB tmpfs on `/var/mnt/ci-ram-pool`, a sparse 24 GiB file in it, and
`zpool create -o ashift=12 -o autotrim=on -o cachefile=none
-o failmode=continue -O compression=zstd-1 -O primarycache=metadata
-O sync=disabled` on that file, run through `chroot /host` with the host's own
`zpool`.

The tmpfs belongs to the host's mount namespace. ZFS opens a file vdev from its
own kernel threads, which resolve the path there, so the pod's mounts are:

| Pod path       | Host path              | Propagation     | Access     | Why                                                                                   |
| -------------- | ---------------------- | --------------- | ---------- | ------------------------------------------------------------------------------------- |
| `/ci-ram-pool` | `/var/mnt/ci-ram-pool` | Bidirectional   | read-write | The tmpfs mounted here propagates to the host, where ZFS opens the vdev               |
| `/host`        | `/`                    | HostToContainer | read-only  | `chroot /host` runs the host's `zpool` and sees the tmpfs; host unmounts propagate in |

`/var/mnt/ci-ram-pool` is the `ci-ram-pool` user volume (see "RAM workspace
pool volume" above, which also has its apply procedure): Talos creates it on
EPHEMERAL at boot. kubelet sees `/var/mnt` read-only, so it cannot create the
directory itself; the hostPath type is `Directory`, and a node without the
user volume leaves the pod in `ContainerCreating` with `FailedMount`, which
`CIRamPoolUnavailable` reports. Once the pod runs, `grep ' /var/mnt/ci-ram-pool '
/host/proc/1/mountinfo` from it shows the tmpfs. Before it imports or creates the pool, the pod
requires the tmpfs in `/host/proc/1/mountinfo`, PID 1's mount table.

```mermaid
flowchart LR
  T["Talos user volume<br/>/var/mnt/ci-ram-pool (directory)"] --> H["host mount ns<br/>/var shared:27"]
  P["pod: mount -t tmpfs<br/>on /ci-ram-pool (Bidirectional)"] -- propagates --> H
  H -- HostToContainer --> R["pod: /host/var/mnt/ci-ram-pool<br/>(chroot /host zpool)"]
  H --> Z["ZFS kernel threads<br/>open /var/mnt/ci-ram-pool/vdev"]
```

Restarting or deleting the pod does not unmount the tmpfs, and neither does
`umount` inside the pod: a pod started after the tmpfs exists is given a bind
of the tmpfs itself, so its `umount` drops only that bind. The pool stays
imported, and `zpool clear`, `zpool online` and `zpool reopen` find the vdev as
on any other pool. Only a reboot unmounts the tmpfs and loses the pool; nothing
imports it at boot (`cachefile=none`), so the DaemonSet then creates a new,
empty one.

Each time the container starts it reconciles from what it finds, and it never
destroys, exports or unmounts anything:

| Found                                           | Action                                                                               |
| ----------------------------------------------- | ------------------------------------------------------------------------------------ |
| Pool imported and ONLINE                        | Left as it is                                                                        |
| Pool imported in any other state                | `zpool status` logged; the pod fails                                                 |
| No pool; tmpfs mounted with its `vdev`          | `zpool import -d /var/mnt/ci-ram-pool -o cachefile=none`                             |
| No pool; tmpfs mounted without a `vdev`         | The vdev and pool are created                                                        |
| No tmpfs; directory empty                       | The tmpfs, vdev and pool are created                                                 |
| No tmpfs; directory not empty                   | The pod fails; inspect the directory before removing anything                        |
| A tmpfs that is not 25 GiB, or has `huge=`      | The pod fails before it truncates or imports anything; see "Remove a leftover tmpfs" |
| No pool; a `vdev` that does not import          | The pod fails; see "Remove a leftover tmpfs"                                         |
| No pool; tmpfs without a `vdev` but other files | The pod fails; inspect the files before removing anything                            |

The pod runs at priority class `ci-ram-pool-reclaim`. When it first rolls out, or
after a reboot that let CI pods fill liskov first, it preempts Woodpecker
`ci-step` pods until its memory request fits; those workflows fail once. It can
preempt nothing else: Delivery's stage Jobs and mc-sandbox pods run at
`batch-low`, above it. `kubectl -n woodpecker-ci get events
--field-selector reason=Preempted` lists what it took. If it still cannot
schedule, it stays Pending, `CIRamPoolUnavailable` fires after 10 minutes, and
the RAM agents' boot gate keeps CI on NVMe.

The pool container writes the pool's health, GUID, free space and resident
memory (its tmpfs's used bytes) to `/run/ci-ram-pool/status` every 15 seconds. The DaemonSet's second container,
`ci-ram-pool-route`, turns that status and the golden workspaces into the
`ci-workspace-route` ConfigMap in `woodpecker-ci`, which decides whether new
RAM workspace claims use the pool or degrade to NVMe (see the wiki's CI
admission explanation). `kubectl -n woodpecker-ci get configmap
ci-workspace-route -o yaml` shows the current state, reason and
`publishedAt`. The publisher is the only container with a service-account
token, bounds each API call at 10 seconds, and is restarted when its last
successful publish is a minute old; `CIRamRouteStale` fires when the ConfigMap
has not changed for 15 minutes.

The RAM workspace agents (`woodpecker-woodpecker-agent-pr-ram` and `-main-ram`
in `woodpecker`) never run on a route from an earlier boot. When that
ConfigMap's `bootId` is not liskov's current boot ID, their
`workspace-route-boot-gate` init container rewrites it as `absent` for this
boot (claims go to NVMe with the NVMe golden) and starts the agent; the route
container's next publish takes it back. So after a reboot the agents start
even if the pool's pod cannot. The gate logs what it found and did:
`kubectl -n woodpecker logs deploy/woodpecker-woodpecker-agent-pr-ram -c workspace-route-boot-gate`.

Any state but ONLINE fails the pod and fires `CIRamPoolUnavailable`; the pool is
left for an operator. Its contents are disposable workspaces, so when
`zpool clear` does not bring it back, recovery is:

1. Confirm no CI workflow is running on it (`kubectl -n woodpecker-ci get pvc`
   for claims of its storage class, once one exists).
2. Read the state through the DaemonSet pod (it has the host's `zpool`):

   ```bash
   POD=$(kubectl -n node-tuning get pods -l app=ci-ram-pool -o name)
   kubectl -n node-tuning exec "$POD" -- chroot /host /usr/local/sbin/zpool status zfspv-pool-ram
   ```

3. Only after reviewing that output, destroy it, remove its vdev file (a
   destroyed pool's vdev cannot be imported, so the pod would otherwise fail on
   it) and restart the pod, which creates a new pool on the same tmpfs:

   ```bash
   kubectl -n node-tuning exec "$POD" -- chroot /host /usr/local/sbin/zpool destroy -f zfspv-pool-ram
   kubectl -n node-tuning exec "$POD" -- rm /ci-ram-pool/vdev
   kubectl -n node-tuning delete "$POD"
   ```

### Remove a leftover tmpfs

The pod fails, and never builds on what it finds, when the tmpfs at
`/var/mnt/ci-ram-pool` is not one it can use:

- **Wrong size.** A tmpfs whose `size=` is not 25 GiB, or that has a `huge=`
  option, is someone else's or an earlier test's. A 24 GiB sparse vdev on a
  smaller tmpfs would fault the pool with ENOSPC under load, so the pod logs
  `FATAL: the tmpfs at /var/mnt/ci-ram-pool is not this pool's` before it
  truncates or imports anything.
- **A vdev that does not import.** A destroyed pool's vdev, or another pool's,
  cannot be imported as `zfspv-pool-ram`, and the pod logs
  `FATAL: ... does not import as zfspv-pool-ram`.
- **Stray files beside a missing vdev.** They would hold memory outside the
  pool, so the pod refuses to create one there.

No pod can fix these. A pod started after the tmpfs exists gets a bind of the
tmpfs itself, so `umount` in the DaemonSet pod drops only that pod's bind and
leaves the host's tmpfs mounted. Only an unmount in the host's mount namespace
removes it, or a reboot.

The host holds the tmpfs twice: once on the user volume's bind, and once,
through `/var`'s shared peer group, tucked under that bind. One host-namespace
`umount` removes both (tested on liskov on 2026-12-10).

1. Confirm no pool is imported from the directory. Only `zfspv-pool-nvme`
   should be listed:

   ```bash
   NODE_POD=$(kubectl -n openebs get pod -l name=openebs-zfs-node \
     --field-selector spec.nodeName=liskov -o jsonpath='{.items[0].metadata.name}')
   kubectl -n openebs exec "$NODE_POD" -c openebs-zfs-plugin -- chroot /host /usr/local/sbin/zpool list -H -o name
   ```

2. Start a short-lived privileged helper with the host's PID namespace. Talos
   has no `umount` binary, so the helper runs its own busybox inside the host's
   mount namespace:

   ```bash
   # The image is the version catalog's library/alpine, as the DaemonSet uses.
   kubectl -n node-tuning run ci-ram-pool-umount --restart=Never \
     --image=docker.io/alpine:latest@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc --overrides='{
       "spec": {
         "nodeSelector": {"kubernetes.io/hostname": "liskov"},
         "hostPID": true,
         "tolerations": [{"key": "ci", "operator": "Equal", "value": "only", "effect": "NoSchedule"}],
         "activeDeadlineSeconds": 900,
         "automountServiceAccountToken": false,
         "containers": [{
           "name": "c", "image": "docker.io/alpine:latest@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc",
           "command": ["/bin/sh", "-c", "trap \"exit 0\" TERM; sleep 600 & wait"],
           "resources": {"requests": {"cpu": "10m", "memory": "16Mi"}, "limits": {"cpu": "200m", "memory": "64Mi"}},
           "securityContext": {"privileged": true, "runAsUser": 0}
         }]
       }}'
   kubectl -n node-tuning wait --for=condition=Ready pod/ci-ram-pool-umount
   ```

3. Unmount the topmost tmpfs at the path, only while it is a tmpfs, never
   with `-l` or `-R`, and stop at the user volume's `xfs` bind. Review the
   "before" lines first:

   ```bash
   kubectl -n node-tuning exec ci-ram-pool-umount -- sh -euc '
     # This shell runs in the helper; its root holds the busybox the host lacks.
     R=/proc/$$/root
     H() { nsenter -t 1 -m -- "$R/lib/ld-musl-x86_64.so.1" "$R/bin/busybox" "$@"; }
     D=/var/mnt/ci-ram-pool
     echo "before:"; H grep " $D " /proc/1/mountinfo
     top=$(H awk -v d="$D" '"'"'$5==d { id[$1]=1; par[$2]=1; for(i=7;i<NF;i++) if($i=="-"){ t[$1]=$(i+1); break } } END { for(k in id) if(!(k in par)) print t[k] }'"'"' /proc/1/mountinfo)
     [ "$top" = tmpfs ] || { echo "topmost mount is $top, not tmpfs; stopping"; exit 1; }
     H umount "$D"
     echo "after:"; H grep " $D " /proc/1/mountinfo'
   ```

   Afterwards only the `xfs` line of the user volume remains. Repeat step 3
   only if a `tmpfs` line is still listed.

4. Delete the helper and restart the DaemonSet pod, which then mounts a new
   tmpfs and creates the pool:

   ```bash
   kubectl -n node-tuning delete pod ci-ram-pool-umount
   kubectl -n node-tuning delete pod -l app=ci-ram-pool
   ```

### Verify after deploying

With no workspaces on the pool, an operator checks that the tmpfs is the
host's, that writes take memory and that freed blocks give it back. The pod's
`/host` is read-only, so the test dataset mounts inside the pool's own tmpfs,
which is writable through it:

```bash
POD=$(kubectl -n node-tuning get pods -l app=ci-ram-pool -o name)
ZPOOL="chroot /host /usr/local/sbin/zpool"
ZFS="chroot /host /usr/local/sbin/zfs"
resident() { kubectl -n node-tuning exec "$POD" -- sh -c "df -B1 /ci-ram-pool | tail -1; $ZPOOL list -Hp -o alloc zfspv-pool-ram"; }

# 1. The tmpfs in PID 1's mount table, the pool and its properties, and the baseline.
kubectl -n node-tuning exec "$POD" -- grep ' /var/mnt/ci-ram-pool ' /host/proc/1/mountinfo   # ... - tmpfs ci-ram-pool rw,size=26214400k,mode=700 (no huge= option: never is the default)
kubectl -n node-tuning exec "$POD" -- sh -c "$ZPOOL list -o name,size,alloc,free,health zfspv-pool-ram; $ZPOOL get -H ashift,autotrim,cachefile,failmode zfspv-pool-ram; $ZFS get -H compression,primarycache,sync zfspv-pool-ram"
resident

# 2. Write 4 GiB that does not compress into a test dataset.
kubectl -n node-tuning exec "$POD" -- sh -c "$ZFS create -o mountpoint=/var/mnt/ci-ram-pool/trim-check zfspv-pool-ram/trim-check && dd if=/dev/urandom of=/host/var/mnt/ci-ram-pool/trim-check/blob bs=1M count=4096 && $ZPOOL sync zfspv-pool-ram"
resident   # tmpfs used about 4 GiB above step 1
# Whether the pages are charged to this pod. In a privileged pod /sys/fs/cgroup is
# the host's root cgroup, so read the pod's own through /proc/1/cgroup.
kubectl -n node-tuning exec "$POD" -- sh -c 'cat "/sys/fs/cgroup$(sed -n "s/^0:://p" /proc/1/cgroup)/memory.current"'   # stays small: ZFS's kernel threads charge the root cgroup

# 3. Destroy it and let autotrim give the memory back.
kubectl -n node-tuning exec "$POD" -- sh -c "$ZFS destroy zfspv-pool-ram/trim-check && rmdir /host/var/mnt/ci-ram-pool/trim-check"
kubectl -n node-tuning exec "$POD" -- sh -c "until [ \"\$($ZPOOL get -H -p -o value freeing zfspv-pool-ram)\" = 0 ]; do sleep 5; done; $ZPOOL sync zfspv-pool-ram"
resident   # autotrim alone: tmpfs used back near step 1; repeat once if trim is still batching
kubectl -n node-tuning exec "$POD" -- sh -c "$ZPOOL trim -w zfspv-pool-ram"
resident   # after an explicit trim: near step 1 for one large file; small files leave more (below)
```

The tmpfs's used bytes are the pool's resident memory; `CIRamPoolOverReservation`
reads the same number from node-exporter. A gap between them and
`zpool list -o alloc` is freed space that still holds memory. Autotrim returns
it in batches, and an explicit `zpool trim` returns most of what autotrim has
not, but not all of it. In the 2026-12-10 feasibility test, two writers of
50,000 small files each, one of them then destroyed, left the vdev holding 1.9
times the live data after autotrim, and 0.69 times it after `zpool trim -w`
reported 100% trimmed. The residual is most likely freed extents under
`zfs_trim_extent_bytes_min` (32 KiB) between live small files, which no trim
issues; it stays until ZFS reuses the space or the pool is recreated at a
reboot. So RAM workspace routing must judge the pool full on the tmpfs's used
bytes, not on ZFS's free space.

#### Compile the admission policies before merging a change to them

The routing policy and guards are CEL that every RAM workspace claim passes
through, and repository tests check it only as rendered text. Before merging a
change to them, an operator compiles the rendered policies against the live API
server. A server-side dry run persists nothing:

```bash
cd packages/homelab/src/cdk8s && bun run build
OUT=$(mktemp)
yq 'select(.kind | test("AdmissionPolicy"))' dist/cluster-admission.k8s.yaml > "$OUT"
kubectl apply --server-side --dry-run=server --force-conflicts \
  --field-manager=admission-preflight -f "$OUT"
```

Every object must report `serverside-applied (server dry run)`. Any `Invalid
value` or compilation error blocks the merge. After the real sync, also check
that the API server's type checking found nothing:
`kubectl get mutatingadmissionpolicy woodpecker-workspace-route.sjer.red -o jsonpath='{.status.typeChecking}'`,
and the same for the `validatingadmissionpolicy`
`woodpecker-workspace-route-guard.sjer.red`.

#### Canary the RAM workspace routing before routing work to it

`woodpecker-ram-workspace-enabled` is enabled only after this canary passes.
Run it after the RAM workspace changes sync and before turning the flag on: the pool
pod Running with `zfspv-pool-ram` ONLINE, the RAM golden seeded, and the
`woodpecker-woodpecker-agent-pr-ram` and `-main-ram` agents Ready and connected. An operator
creates canary claims and reads back what the routing policy made of them. The
policy matches only `woodpecker-ci`, so the canary lives there under the
`ci.sjer.red/workspace-route-canary` label. The production binding skips that
label, and a canary binding routes it from a ConfigMap the operator controls.
Do not edit the live `ci-workspace-route`: its publisher rewrites it every 15
seconds. No pod mounts a canary claim, so nothing is provisioned.

```bash
NS=woodpecker-ci
# The NVMe golden the degraded case should clone (empty is fine).
NVME=$(kubectl -n "$NS" get configmap ci-workspace-golden -o jsonpath='{.data.snapshot}')
kubectl apply -f - <<YAML
apiVersion: admissionregistration.k8s.io/v1
kind: MutatingAdmissionPolicyBinding
metadata:
  name: woodpecker-workspace-route-canary.sjer.red
spec:
  policyName: woodpecker-workspace-route.sjer.red
  paramRef:
    name: ci-workspace-route-canary
    namespace: $NS
    parameterNotFoundAction: Deny
  matchResources:
    objectSelector:
      matchLabels:
        ci.sjer.red/workspace-route-canary: "true"
YAML

canary() {  # canary <state> <route> <class> <size> <snapshot> <claim>
  kubectl -n "$NS" create configmap ci-workspace-route-canary --dry-run=client -o yaml \
    --from-literal=state="$1" --from-literal=reason="operator canary" \
    --from-literal=route="$2" --from-literal=storageClassName="$3" \
    --from-literal=storage="$4" --from-literal=snapshot="$5" | kubectl apply -f - || return
  claim_yaml=$(cat <<YAML
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: $6
  namespace: $NS
  labels:
    ci.sjer.red/workspace-route-canary: "true"
spec:
  accessModes: [ReadWriteMany]
  storageClassName: ci-workspace-ram
  resources:
    requests:
      storage: 12Gi
YAML
)
  # Admission caches the new binding and parameter asynchronously. Prove that
  # this claim is mutated as requested before creating the real PVC.
  printf '%s\n' "$claim_yaml" | kubectl apply --dry-run=server -o json -f - |
    jq -e --arg class "$3" --arg size "$4" --arg snapshot "$5" --arg route "$2" \
      '.spec.storageClassName == $class and .spec.resources.requests.storage == $size and (if $snapshot == "" then .spec.dataSource == null else .spec.dataSource.name == $snapshot end) and .metadata.labels["ci.sjer.red/workspace-route"] == $route' >/dev/null ||
    { echo "Canary binding/parameter not ready; retry before creating the PVC" >&2; return 1; }
  printf '%s\n' "$claim_yaml" | kubectl apply -f -
  kubectl -n "$NS" get pvc "$6" -o jsonpath='{.spec.storageClassName} {.spec.resources.requests.storage} {.spec.dataSource.name} {.metadata.labels.ci\.sjer\.red/workspace-route} {.metadata.labels.ci\.sjer\.red/workspace-route-state} {.metadata.labels.velero\.io/backup} {.metadata.annotations.ci\.sjer\.red/workspace-route-reason}{"\n"}'
}

# ready, expect: ci-workspace-ram 12Gi ci-workspace-golden-ram-canary ram ready disabled
canary ready ram ci-workspace-ram 12Gi ci-workspace-golden-ram-canary ram-route-canary-ready
# absent, expect: ci-workspace 64Gi <NVME> nvme-degraded absent disabled absent: operator canary
canary absent nvme-degraded ci-workspace 64Gi "$NVME" ram-route-canary-absent
# back to ready, expect the ready line again
canary ready ram ci-workspace-ram 12Gi ci-workspace-golden-ram-canary ram-route-canary-ready-again

kubectl -n "$NS" delete pvc ram-route-canary-ready ram-route-canary-absent ram-route-canary-ready-again
kubectl -n "$NS" delete configmap ci-workspace-route-canary
kubectl delete mutatingadmissionpolicybinding woodpecker-workspace-route-canary.sjer.red
```

If the server dry run rejects a claim just after the binding or ConfigMap was
created, retry that canary call after admission observes them; the function
does not create the PVC until the dry run shows the intended route. Any
persistent rejection or wrong readback means the routing policy is wrong. Keep
the flag off and fix the policy first. `disabled` is the Velero backup label
the PVC backup policy gives a disposable workspace claim; a `ready` claim
rejected as "absent from the explicit backup policy" means that policy does
not yet classify the `ci-workspace-ram` class.

### Roll back and tear down

Turning `woodpecker-ram-workspace-enabled` off routes new workspaces back to
NVMe; it is not a capacity rollback. The `ramPool` carve and the pool's memory
stay until all three steps below are done, so CI has less compute memory than
before the pool until then.

1. Turn the flag off and wait until no claim of the `ci-workspace-ram` storage
   class remains:

   ```bash
   kubectl -n woodpecker-ci get pvc -o json \
     | jq -r '.items[] | select(.spec.storageClassName == "ci-workspace-ram") | .metadata.name'
   ```

2. Revert the pool's commits, including the `ramPool` carve and the pool split
   in `src/cdk8s/src/misc/ci-admission-budget.json`, and let the release
   reconcile. Deleting the DaemonSet destroys nothing: the tmpfs and the
   imported pool (up to 24 GiB) stay on liskov with no memory request and no
   alerts until a reboot or step 3.
3. After confirming step 1 again, destroy the pool and delete its vdev file
   from the OpenEBS node plugin on liskov, which has the host root and sees
   the tmpfs through it. Deleting the file frees the tmpfs's pages; the empty
   tmpfs mount holds no memory and goes away at the next reboot, or at once
   with steps 2 to 4 of "Remove a leftover tmpfs". Without `-f`,
   `zpool destroy` refuses a pool that still has a mounted dataset.

   ```bash
   NODE_POD=$(kubectl -n openebs get pod -l name=openebs-zfs-node \
     --field-selector spec.nodeName=liskov -o jsonpath='{.items[0].metadata.name}')
   kubectl -n openebs exec "$NODE_POD" -c openebs-zfs-plugin -- chroot /host /usr/local/sbin/zpool destroy zfspv-pool-ram
   kubectl -n openebs exec "$NODE_POD" -c openebs-zfs-plugin -- rm /host/var/mnt/ci-ram-pool/vdev
   kubectl -n openebs exec "$NODE_POD" -c openebs-zfs-plugin -- df -B1 /host/var/mnt/ci-ram-pool   # Used 0
   ```

   Remove `patches/ci-ram-pool-volume.yaml` from the machine configuration
   last; the empty directory it leaves on EPHEMERAL costs nothing.
