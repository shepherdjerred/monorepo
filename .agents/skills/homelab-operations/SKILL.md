---
name: homelab-operations
description: Inspect, troubleshoot, reconcile, or verify the live homelab across ArgoCD, Kubernetes, Talos, storage, backups, networking, and observability. Use for incidents, health checks, deployment verification, or production operations.
---

# Homelab operations

Start read-only. Establish the intended revision and owning repository source
before considering a live mutation. Use the existing `toolkit`, `argocd`,
`kubectl`, `talosctl`, Grafana, and provider wrappers; never expose credentials.

## Investigation order

Before an intervention, run `toolkit incident check --json` and pull
`toolkit forum list --kind notice --json`. A breakage you are fixing is an
incident you command, and a planned disruption (upgrades, paused CI) is a
maintenance window (`incident-response`); a contended resource stays a Forum
notice. Coordinate with the recorded commander or session, record scope and
exit condition, check expired notices with `--all` when investigating an
unexplained pause or pin, and resolve with read-back evidence after authorized
cleanup. Commanding an incident is coordination, not permission: the
intervention itself still needs this skill's authorization.

1. Identify the service, namespace, ArgoCD Application, expected revision, and
   source definition.
2. Check exact-head CI and artifact publication when deployment is involved.
3. Inspect ArgoCD desired/live state and operation history.
4. Inspect Kubernetes rollout, events, probes, logs, and resource pressure.
5. Check dependencies: DNS, certificates, network policy, storage, secrets, and
   external control planes.
6. Exercise the user-visible path or a service-specific acceptance probe.

Correlate evidence before changing anything. A healthy pod does not prove the
route, and an ArgoCD `Healthy` state does not prove application behavior.

Use the repository release workflow for root syncs and pruning. `OutOfSync` or
`requiresPruning` alone does not identify a safe prune candidate. Never bypass
the exact revision, rendered inventory, cascade annotation/finalizer,
apply-safety preflight, or request UUID ownership.

Storage and backup work is data-sensitive. Inspect the StorageClass, PVC/PV,
snapshot or backup object, retention policy, and restore path before mutation.
Treat a successful backup job and a verified restore as separate claims.
Velero's scheduled backups are the only backup of volumes, except SeaweedFS's:
its objects are copied to the Backblaze `seaweedfs-backups` bucket by
`filer.backup`, except the rebuildable buckets it excludes.

Prefer a GitOps repair when the source is wrong. A narrowly scoped live action
is appropriate for diagnosis or emergency recovery only when authorized; record
what must be reconciled back to source.

For uncertain tuning or optimization changes (SSD writes, ZFS/storage IO,
memory/CPU sizing, caching, CI runners), follow the `experiments` skill: capture
a quantitative baseline before rollout, create and start a Hub Experiment,
measure after rollout, and record `keep` or `revert` before closing out.
