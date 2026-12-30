# Talos Configuration

This directory contains Talos machine configuration patches and tooling for the homelab cluster.

## Directory Structure

Each node owns a symmetric directory — `<node>/image.yaml` (Image Factory
schematic) + `<node>/patches/` (machine config patches):

- `torvalds/` - Control-plane node (Intel 14900K; runs all prod)
- `liskov/` - CI-only worker node (AMD 9950X; join runbook in `liskov/README.md`)
- `pods/` - Static pod definitions (shared)
- `update-image-id.ts` - Script to check/update the pinned installer references for **all** nodes; `bun run check:talos` runs it in `--check` mode

## Patches

Patches are applied to the base Talos machine configuration to customize the cluster nodes.

### kubelet.yaml

**Purpose**: Configure kubelet settings

**Current settings**:

- `max-pods: 400` - Maximum number of pods per node (increased from 300; fits inside the node's `/23` pod CIDR of 510 usable IPs)
- `memoryReservationPolicy: TieredReservation` and `memoryThrottlingFactor: 0.9` - K8s cgroup v2 MemoryQoS (matching `liskov`), setting `memory.min`/`memory.low` from pod requests and `memory.high` at 90% headroom to throttle memory bursts before abrupt OOM kills
- `systemReserved.memory: 18Gi` - Non-pod memory reserved for ZFS ARC (16 GiB) plus ~2 GiB for Talos host daemons; the live `/system` cgroup peaked at 1.2 GiB. The 40 GiB CI-era budget included a CI build storm that now runs on liskov. Keep this value above `zfs_arc_max`, and re-raise both in lockstep if production measurements show a larger burst.
- `systemReserved.cpu: 4` - Non-pod CPU reserved for the host and control-plane services
- `kubeReserved.memory: 8Gi` - Memory reserved for Kubernetes system daemons (raised 2Gi → 8Gi 2026-07-11 after the /podruntime memcg-OOM outage; see the original investigation)
- `kubeReserved.cpu: 1` - CPU reserved for Kubernetes system daemons
- Production pod requests are scaled at admission (CPU ×0.5, memory ×0.8) before the scheduler compares them with the allocatable these reservations leave. See `src/cdk8s/src/resources/cluster-baseline/request-overcommit.ts`.
- Eviction thresholds - Hard floor at `memory.available: 4Gi`, soft floor at `memory.available: 8Gi` for 2 minutes (raised from 2/4Gi 2026-07-11 so kubelet evicts before the kernel enters ZFS direct-reclaim thrash)
- `podPidsLimit: 4096` - Cluster-wide (node-wide) cgroup pids.max cap per pod. Prevents an unbounded fork/thread explosion in any one pod from exhausting the node's process table. 2026-07 CI-freeze hardening — **needs live PID-headroom verification under real heavy-concurrency load**; watch for `PIDPressure` node conditions.
- `enforceNodeAllocatable: [pods, system-reserved, kube-reserved]` plus `systemReservedCgroup: /system` / `kubeReservedCgroup: /podruntime` - Real cgroup ceilings, not just accounting. **2026-07-09 first attempted this without the `*ReservedCgroup` fields and it crash-looped kubelet on every boot** (see the original investigation); fixed 2026-07-10 by adding the cgroup paths (sourced from `siderolabs/talos`'s own `pkg/machinery/constants/constants.go`, not guessed — `/system` is Talos's `CgroupSystem`, `/podruntime` is `CgroupPodRuntimeRoot` covering kubelet + the k8s containerd runtime + etcd). Live-verified 2026-07-10/11: `/sys/fs/cgroup/system/memory.max` and `/sys/fs/cgroup/podruntime/memory.max` exactly match the reservations above (originally 56Gi/2Gi, then 24Gi/8Gi after the 2026-07-10/11 re-sizings, now 18Gi/8Gi after 2026-10-31).
- `imageMaximumGCAge: 720h`, `imageGCHighThresholdPercent: 70`, and `imageGCLowThresholdPercent: 60` - Expire images unused for 30 days and keep threshold-based cleanup below the nodefs eviction band.

**Applied**: reconciled live on torvalds 2026-08-29 via full-document `talosctl apply-config --mode=try`, followed by `--mode=no-reboot` confirmation (NOT `talosctl patch machineconfig` — confirmed on this node that `patch` appends list fields like `enforceNodeAllocatable` instead of replacing them, see the crash-loop log). Effective kubelet configuration reported `systemReserved.memory: 24Gi`, `imageMaximumGCAge: 720h0m0s`, and image-GC thresholds `70/60`; `/sys/fs/cgroup/system/memory.max` was exactly 24 GiB, allocatable memory rose from `76947000Ki` to `93724216Ki` (+16 GiB), kubelet GC lowered image-filesystem use from 77.42% to 69.80%, and every Talos service remained running with no pressure condition.

**2026-10-31 systemReserved cut**: applied live with `talosctl patch machineconfig --mode=no-reboot`, changing only `systemReserved.memory` 24Gi → 18Gi. Allocatable memory rose from `93728788Ki` to `100020244Ki`, `/sys/fs/cgroup/system/memory.max` reads 18 GiB, and `enforceNodeAllocatable` remained `[pods, system-reserved, kube-reserved]` (the patch touched no list field).

### apiserver.yaml

**Purpose**: Size the kube-apiserver static pod's requests to its measured footprint.

**Current settings**: `KubeAPIServerConfig.resources.requests` is `200m` CPU (the Talos default) and `2816Mi` memory. The 512Mi Talos default was a fifth of the measured RSS (p95 2.59Gi, max 2.76Gi over 14 days), which made the control plane the kubelet's first eviction candidate under memory pressure. Static pods are mirror pods, so admission-time request scaling never applies to it.

Resource changes require a separately reviewed full-configuration update that
retains the live format, identities, and unrelated settings. Keep the modern
`KubeAPIServerConfig` patch separate from existing legacy API server fields.
The bounded promotion operator below preserves API server resources.

**Caution**: on a single control-plane node, a change to the kube-apiserver static pod can stall it. Talos re-renders the pod and the kubelet stops the old one, but never starts the new one: each sync ends with its volumes mounted and `context deadline exceeded`, and no sandbox is created. The kubelet's volume manager stays blocked while the API it would query is down, so the outage lasts until someone intervenes. Watch `talosctl containers -k` for a new `kube-apiserver` container. If none appears within a minute, run `talosctl service kubelet restart`. The kubelet restart briefly unregisters the ZFS CSI driver, so `FailedMount` events and crashloops in API-dependent controllers follow for a few minutes before they clear on their own.

### zfs.yaml

**Purpose**: Configure ZFS kernel module parameters

**Current settings**:

- `zfs_arc_max: 17179869184` (16 GiB) - Maximum ARC size, kept below the kubelet `systemReserved.memory: 18Gi`
- `zfs_arc_min: 8589934592` (8 GB) - Minimum ARC size

**Background**: The cap has oscillated 48 → 62.5 → 48 → 16 GiB. It was raised to 62.5 GiB (≈50% of RAM) to quell recurring **hash-collision / ARC-eviction** alerts caused by the cache running at ~98%. However, 62.5 GiB exceeds what the kubelet reserves as non-pod memory, so under CI build storms ARC + pod-allocatable + OS could oversubscribe the 128 GiB of physical RAM and hard-freeze the node (kube-apiserver, apid, and even `talosctl processes` timing out; recovered only by manual reboot). Lowered back to 48 GiB (2026-07-05) so ARC can never exceed the reservation. **Right-sized to 16 GiB (2026-07-10)** after 30d of Prometheus evidence showed 48 GiB was habit, not demand: ARC hit rate p50 99.95% (worst hour 89.6%), miss rate p50 3 reads/s, ghost hits (misses a bigger ARC would have caught) p95 ~580/s — trivially served by the NVMe pool. The hash-collision remediation via ARC size demonstrably failed (collisions still p50 36/s, p95 5.1k/s at 48 GiB), so that justification is dead; the alert thresholds were retuned instead (`src/cdk8s/src/resources/monitoring/monitoring/rules/storage/zfs.ts`). The freed 32 GiB raised torvalds pod allocatable from 59.4Gi to approximately 91.4Gi at that time; this historical torvalds value is not liskov's current approximately 83.5Gi allocatable model. `ZfsArcHitRateLow` (<85%) is the canary that 16 GiB is too small; if it fires sustained, raise `zfs_arc_max` and `systemReserved.memory` in lockstep — never let ARC exceed the reservation.

**2026-07-10 drift found and fixed**: the live `kernel.modules` zfs parameters were still at the stale 62.5 GiB value (plus an undocumented `zfs_arc_average_blocksize=4096`) from an orphaned, never-merged branch (commit `8a1c331b5`, "Codex worktree snapshot: archive-cleanup", 2026-06-05 — confirmed via `git merge-base --is-ancestor 8a1c331b5 HEAD` returning false) applied directly to the node and never touched by the 2026-07-05 revert. The actual runtime ARC size was correct (48 GiB, verified via `talosctl -n torvalds read /sys/module/zfs/parameters/zfs_arc_max`) only because the `image.yaml` sysfs override re-asserts it — the module-load parameter itself was a latent landmine. Corrected live via full-document `talosctl apply-config` to exactly match this file (`zfs_arc_max`/`zfs_arc_min` only, `average_blocksize` dropped as undocumented/unmerged).

### sysctls.yaml

**Purpose**: Kernel sysctls

**Current settings**:

- `kernel.kptr_restrict: 1` - Talos defaults to 2 (KSPP), which hides /proc/kallsyms addresses from all readers, including privileged containers. Value 1 exposes them to CAP_SYSLOG holders only, which the alloy eBPF profiler needs for kernel stack symbolization.
- `kernel.panic_on_rcu_stall: 1` - 2026-07 CI-freeze hardening bonus signal. **Not** the primary auto-recovery mechanism (see `watchdog.yaml` below) — live-verified that `kernel.hung_task_panic`/`kernel.hung_task_timeout_secs` do not exist on this kernel (`CONFIG_DETECT_HUNG_TASK` not compiled in), and even where present those only watch D-state (blocked) tasks, not the R-state runqueue-contention failure mode actually observed. RCU stalls are a closer, though not guaranteed, match. Costs nothing to enable.
- `net.ipv4.neigh.default.gc_thresh1: 4096`, `gc_thresh2: 8192`, `gc_thresh3: 16384` - Linux accounts the IPv4 ARP neighbor table (`arp_cache`) globally across all network namespaces on a node. The kernel defaults (`128`/`512`/`1024`) overflowed on `torvalds` at ~258 pods over `cni0` (INC-50), causing packet drops, 4s CoreDNS `SERVFAIL` timeouts, and probe/502 failures. Applied to both `torvalds` and `liskov`.

**Applied**: 2026-06-12 (`kernel.kptr_restrict`, `talosctl patch machineconfig --patch @patches/sysctls.yaml`, no reboot needed). `kernel.panic_on_rcu_stall` — applied live on torvalds 2026-07-09, confirmed via `talosctl -n torvalds read /proc/sys/kernel/panic_on_rcu_stall` → `1`. `net.ipv4.neigh.default.gc_thresh1/2/3` — applied live on `torvalds` and `liskov` 2026-12-06 via `talosctl patch machineconfig --mode=no-reboot`, confirmed via `/proc/sys/net/ipv4/neigh/default/gc_thresh{1,2,3}` → `4096`/`8192`/`16384` (overflows stopped immediately; `torvalds` settled around ~1,290 entries).

**Known limitation**: this alone does NOT make the alloy eBPF profiler work. The SecureBoot image boots with kernel lockdown in `confidentiality` mode, which disables the `bpf_probe_read*()` helpers entirely ("program of this type cannot use helper bpf_probe_read"). Fixing that requires regenerating the factory image schematic with `extraKernelArgs: [-lockdown, lockdown=integrity]` and a node upgrade. See <https://github.com/falcosecurity/libs/issues/2736> and <https://github.com/siderolabs/talos/pull/8535>.

### watchdog.yaml

**Purpose**: Hardware watchdog — the **primary** auto-recovery mechanism for the 2026-07 CI-freeze failure mode (a watchdog fires because its heartbeat is missed, not because the kernel self-diagnoses an error, which is why it fits a pure runqueue-contention freeze where the kernel never technically "hangs" or "panics").

**Current settings**:

- `machine.kernel.modules`: `iTCO_wdt`, `heartbeat=60`/`nowayout=1`. Feasibility confirmed live 2026-07: the module is already auto-loaded by the kernel (Intel Z790-class chipset TCO controller) and `/sys/class/watchdog/watchdog0` already exists (`identity=iTCO_wdt`, `state=inactive`, default `timeout=30`). This pins the load explicitly for reproducibility (`iTCO_vendor_support` is not built into the Talos kernel and must not be listed).
- `WatchdogTimerConfig`: `device: /dev/watchdog0`, `timeout: 3m0s`.

**Applied**: live on torvalds 2026-07-10 via full-document `talosctl apply-config --mode=no-reboot` (also deduped a pre-existing, unrelated `i915`/`zfs` `kernel.modules` duplication found live in the same list — see `zfs.yaml` above). Verified: `talosctl -n torvalds get watchdogtimerstatus` shows `owner: runtime.WatchdogTimerController` (Talos's own controller, i.e. `machined`, is doing the petting — the desired behavior) with `feedInterval: 1m0s` against the `3m0s` timeout. Node observed stable (no reboot, `talosctl health` clean) for the full 3-minute timeout window post-apply and after.

See the original investigation for the full investigation and why hung-task-panic sysctls were considered and rejected in favor of this.

### etcd-metrics.yaml

**Purpose**: Serve etcd's Prometheus metrics so the kube-prometheus-stack `kubeEtcd` scrape works. Talos runs etcd as a host service (not a kube-system pod), and by default its metrics are only reachable on the authenticated client port — so the chart's etcd dashboard and alert rules (including the repo's own `EtcdHighFragmentation`) had no data and could never fire.

**Current settings**:

- `cluster.etcd.extraArgs.listen-metrics-urls: http://0.0.0.0:2381` - Dedicated plaintext metrics listener (`/metrics` and `/health` only — no client API is exposed on this port). Port 2381 is the kube-prometheus-stack default; the chart values pin the scrape target to torvalds via `kubeEtcd.endpoints` (`PROD_NODE_INTERNAL_IP` in `src/cdk8s/src/misc/nodes.ts`).

**Active and verified**: torvalds serves the dedicated metrics listener on port 2381, its `/health` endpoint succeeds, and Prometheus reports `up{job="kube-etcd"} == 1`. The protected etcd service does not restart when this argument changes; configuration changes take effect at the next planned node reboot. Verify the running listener and scrape target after that reboot, and do not mark the dashboard verified from configuration alone. Rollout evidence belongs in the upgrade PR.

### flannel-network-policies.yaml

**Purpose**: Enforce NetworkPolicies by running `kube-network-policies` as a second container of the `kube-flannel` DaemonSet.

**Current settings**: `KubeFlannelCNIConfig.kubeNetworkPoliciesEnabled: true`. The document is control-plane only, so `liskov` has no such patch; the control plane renders the DaemonSet for both nodes. Talos 1.15.0 pins enforcer v1.1.3.

The live `torvalds` configuration keeps the legacy `cluster.network` section, which Talos refuses beside this document. The live switch is the legacy key `cluster.network.cni.flannel.kubeNetworkPoliciesEnabled`. A change to either form only re-renders the bootstrap manifest; the cluster changes at the next manifest sync. The window procedure, its rollback and the enforcer's known bugs are in [Switch on network policy enforcement](../../../docs/wiki/src/content/docs/how-to/switch-on-network-policy-enforcement.md).

The enforcer serves metrics on port 9080 of every node address. No `NetworkRuleConfig` restricts it: the first such rule also creates the Talos host ingress chain, which drops conntrack-invalid packets on every port.

### pod-network.yaml

**Purpose**: Give each node a /23 pod block (510 IPs) from 10.244.0.0/16 instead of the default /24 (254), and bound terminal pod retention.

**Current settings**: `cluster.controllerManager.extraArgs.node-cidr-mask-size-ipv4: "23"` and `terminated-pod-gc-threshold: "50"` (replacing Kubernetes' 12,500 default so Failed/Succeeded pods reap automatically). Only the IPv4 flag is set, because the generic mask flag conflicts with the family flags Talos renders. Applied live in INC-135 after torvalds reached 250/254 pod IPs: nodes re-registered and now hold torvalds 10.244.2.0/23 and liskov 10.244.4.0/23, and the cni0 bridges moved to 10.244.2.1 and 10.244.4.1. A mask change only affects new node allocations; existing nodes keep their block until they re-register.

### dns.yaml and the CoreDNS Corefile

**Purpose**: Set the torvalds host resolvers to `100.100.100.100` (Tailscale MagicDNS) and then `192.168.1.1` (the LAN router), with the search domain `tailnet-1a49.ts.net`. liskov keeps its DHCP resolver and has no search domain.

CoreDNS runs only on torvalds and forwards through the Talos host DNS cache (`169.254.116.108`). The router answers NXDOMAIN for every tailnet name. When MagicDNS is slow, the host cache falls back to the router, so a real tailnet host such as `seaweedfs-s3` or `charts` returns a cached "no such host". The kubelet also copies the search domain into every torvalds pod, so each lookup from those pods also queries `<name>.tailnet-1a49.ts.net`.

Talos 1.14 renders a fixed Corefile; `KubeCoreDNSConfig` has only `enabled` and `image`. The `cluster-platform` Application therefore owns `kube-system/coredns` (`src/cdk8s/src/resources/cluster-baseline/coredns.ts`). The Corefile keeps the Talos default `.:53` block and adds a `tailnet-1a49.ts.net:53` block. That block:

- answers names with two or more labels before the zone (search expansions) with NXDOMAIN;
- forwards every device name to MagicDNS only, never to the router.

The ConfigMap is marked `Delete=false,Prune=false`, because CoreDNS cannot start without it.

Talos's bootstrap controller never updates an existing object. `talosctl upgrade-k8s` does: its manifest sync force-applies the default Corefile. ArgoCD's server-side apply also forces, so self-heal restores the repository Corefile; neither writer can fail on a field-manager conflict. If a new Corefile fails to load, CoreDNS's `reload` keeps serving the previous one.

### Other Patches

- `interface.yaml` - Network interface configuration
- `scheduling.yaml` - Node scheduling settings
- `certsans.yaml` - Talos and Kubernetes API certificate SANs for management endpoints
- `image.yaml` - Custom system extensions and image configuration
- `image-verification.yaml` - `ImageVerificationConfig` (Talos v1.13+) verifying Sigstore keyless signatures for core Kubernetes (`registry.k8s.io/kube-*`, `etcd`) and Sidero Labs (`ghcr.io/siderolabs/kubelet`) system images while leaving unmatched third-party registries allowed
- `tailscale.example.yaml` - Example Tailscale configuration

### Node Debugging

Prefer `toolkit talosctl --nodes <node> debug --image <image-ref>` (Talos v1.13+) for ephemeral privileged node troubleshooting. It attaches directly over the Talos API without scheduling a Kubernetes pod, so it still works during a control-plane outage. Retain `pods/shell.yaml` only for Kubernetes-scheduled ZFS bootstrap tasks.

## Source validation and bounded updates

```bash
bun run --cwd packages/homelab talos:config validate-source
bun run --cwd packages/homelab talos:promotion-sandbox
```

`machine-config.ts` owns the complete public Torvalds and Liskov patch
inventories (`TORVALDS_SOURCE_PATCHES`, `LISKOV_SOURCE_PATCHES`). Its source
validator generates synthetic controlplane and worker identities in memory,
substitutes a synthetic Tailscale extension credential, and passes each complete
merged configuration to native `talosctl validate` through stdin. It reads
neither the real private Tailscale patch nor a production secrets bundle.
`--talosctl <path>` selects a specific validator binary for contributor checks.

The Torvalds installer uses `UnattendedInstallConfig`; `ResolverConfig`,
`KubeNodeConfig`, `KubeletConfig`, `KubeAPIServerConfig`, and `KubeProxyConfig`
carry the corresponding operational settings. The installer image remains the
catalog-pinned SecureBoot image, and its CEL disk selector preserves the exact
OS-disk serial. The scheduling patch clears the generated control-plane taint
without removing its node identity labels.

The exported `prepareTorvaldsSandboxUpdate(currentYaml, runner)` accepts an
existing complete configuration and returns `{ config, evidence }` in memory.
It changes only the declared namespace quota and the immutable named seccomp
profiles, preserves all other documents and fields, and validates the full
result through stdin. It adds each declared profile that is missing and never
removes one. An unexpected current quota, duplicate profile, differing value
under the same versioned profile name, malformed YAML, or unrelated semantic
change fails.
The lower-level `plan-update` CLI reads the current configuration from stdin and
prints only evidence, never the returned configuration.

Human operations, ordering, live read/version guards, acceptance, and rollback
belong in [Install promotion sandbox prerequisites](../../../docs/wiki/src/content/docs/how-to/install-promotion-sandbox-prerequisites.md).
The operator command captures authenticated reads, validation and no-reboot
full-config apply without writing credential-bearing files. A fresh read/version
guard detects a competing change; it is not a server-side conditional write.

## Regenerating the promotion seccomp profile

[`seccomp/promotion-policy.json`](seccomp/promotion-policy.json) lists every
profile the node carries. Each entry is the canonical profile name, generated
patch, reviewed versions, capabilities, baseline checksum, and syscall delta.
`selected` names the one the promotion chart references and the operator's
runtime guard follows; any other entry is a replacement staged ahead of its
release or a predecessor awaiting retirement. Each profile is generated into
its own `torvalds/patches/<patch>.yaml`, which Talos appends to the node's
profile list.

A profile is containerd's unmodified default for the worker's bounding
capabilities, with the entry's `delta` rules appended and nothing removed. The
delta admits the two `clone` flag sets and the `unshare(CLONE_NEWUSER)` call
Bubblewrap uses to create its namespaces, `mount` and `pivot_root` for its
root filesystem, and `umount2` with `MNT_DETACH`.

The adjacent Go generator uses the upstream containerd implementation pinned by
`go.mod` and `go.sum`, so it reproduces only the entry reviewed for that
release. An older entry stays bound to its committed patch by its baseline
checksum. Build from the repository root:

```bash
GOOS=linux GOARCH=amd64 CGO_ENABLED=0 \
  go -C packages/homelab/src/talos/seccomp build -mod=readonly -trimpath \
  -o /tmp/promotion-seccomp-generator .
```

Run that binary inside the inspected Linux amd64 worker image, with networking
disabled, no capabilities, and no new privileges. Name the profile and supply
all four observed runtime versions; the current reviewed invocation is:

```bash
/tmp/promotion-seccomp-generator \
  --profile-name promotion-codex-01720-containerd-239-v1.json \
  --talos-version 1.15.0 \
  --containerd-version 2.3.9 \
  --codex-version 0.172.0 \
  --bubblewrap-version 0.12.0 \
  --codex-cli /app/node_modules/.bun/@openai+codex@0.172.0/node_modules/@openai/codex/bin/codex.js
```

Talos/containerd values come from node readback, or from the target release's
published component versions when the profile is staged ahead of an upgrade;
the operator then requires the live pair before the chart may select it. The
generator also invokes the
installed system Bubblewrap and Codex CLI, verifies its compiled containerd
dependency and architecture, and checks the complete baseline hash before
adding the delta.
That hash binds the reviewed capability set and kernel-conditioned rules;
the current baseline includes containerd's Linux ≥4.8 rules. A mismatch requires
review, rather than updating the checksum merely to make generation pass.
`catalog-pins.test.ts` checks every entry's exact baseline and delta, and the
selected entry's source Talos/Codex versions, actual worker capabilities, and
quota. Emulated execution proves
generation only; runtime acceptance uses the actual production architecture.

The system Bubblewrap probe records installed software; it does not establish
sandbox startup. The native ARM64 Codex sandbox proof used Codex's official
bundled platform helper, not the system Bubblewrap executable. Promotion's
follow-on workload change selects the official Codex 0.172.0 platform helper.
Accept that selected helper and its isolation boundaries on the production
architecture before resuming promotion work.

Capture stdout as YAML, then format it with repository Prettier using
`--stdin-filepath` set to the entry's patch under
`packages/homelab/src/talos/torvalds/patches/`. The formatted output must
exactly match that file when reproducing an unchanged policy.

For a reviewed content change (when `baselineSha256`, `codexVersion`,
`capabilities`, or `delta` changes), add an entry keyed by `baselineSha256`
(`promotion-codex-<codex>-baseline-<sha12>-v1.json`) with its own patch, and
move the generator's containerd pin when the runtime changes.
`TORVALDS_SOURCE_PATCHES` derives its seccomp patches automatically from
`promotion-policy.json` and rejects duplicate `(baselineSha256, capabilities,
delta)` entries: when a Talos/containerd upgrade produces the same
`baselineSha256`, update `talosVersion`/`containerdVersion` in place instead of
minting a duplicate patch. Leave `selected` alone when staging a replacement:
the node must carry the replacement before any chart selects it. Change
`selected` in the delivery that moves the dependency's source pin, and remove
the old entry and patch after no desired or running pod references it. Live
installation, the switch, and retirement remain in the linked operator how-to.
