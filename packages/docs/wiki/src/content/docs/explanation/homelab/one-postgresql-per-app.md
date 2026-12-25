---
title: Why each app gets its own PostgreSQL cluster
description: Why the homelab runs one single-instance PostgreSQL cluster per app instead of pooling small databases, what it actually costs, and when consolidating would pay off.
sidebar:
  order: 10
---

Running a dedicated PostgreSQL cluster for each hosted app is cheap on bare
metal, and pooling them would trade away clean restores and blast-radius
isolation for negligible savings.

Every stateful app in the homelab owns a single-instance Zalando
`postgres-operator` cluster in its own namespace, backed by a node-local ZFS
volume on `torvalds`. Across 15 production clusters, PostgreSQL consumes a
single-digit percentage of node memory, CPU, and NVMe space.

## What 15 clusters actually cost

A December 2026 snapshot of all 15 live clusters plus `postgres-operator` on
`torvalds` shows how little overhead the per-app model adds:

| Resource                    | All 15 clusters + operator | Share of `torvalds` | Heavy pair (`temporal` + `woodpecker`) | Other 13 clusters combined |
| --------------------------- | -------------------------- | ------------------- | -------------------------------------- | -------------------------- |
| Live RAM                    | 2.49 GiB                   | 2.6%                | 0.66 GiB                               | 1.76 GiB (~138 MiB avg)    |
| Admitted RAM requests       | 3.51 GiB                   | 3.7%                | 0.64 GiB                               | 2.82 GiB                   |
| Live CPU                    | 190m                       | 0.7%                | 115m                                   | 74m (most idle at 2–4m)    |
| ZFS NVMe (live + snapshots) | 174.06 GiB                 | 4.7%                | 160.54 GiB                             | 13.52 GiB                  |

Declared pod requests are slightly higher than admitted requests because the
[request overcommit policy](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/cluster-baseline/request-overcommit.ts)
halves CPU requests and scales memory requests to 85% on `torvalds`.

Disk usage is dominated by data volume rather than cluster count. Every app
cluster requests a `32Gi` PVC by default on `zfs-ssd` or `zfs-ssd-lz4`, as defined in
[`single-app-postgresql.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/postgres/single-app-postgresql.ts).
Because OpenEBS ZFS LocalPV is thin-provisioned with LZ4 compression, empty
headroom consumes nothing on disk. `temporal` and `woodpecker` account for
92.2% of all PostgreSQL disk usage, mostly from retained ZFS snapshots on
high-churn tables.

There is no managed cloud database bill. Offsite backups ship as age-encrypted
Velero ZFS streams to Backblaze B2, where cost tracks stored gigabytes and
block churn rather than the number of small clusters. Continuous WAL archiving
is disabled in
[`zfs-wal-parameters.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/postgres/zfs-wal-parameters.ts).

## Why consolidating is a bad trade

Pooling the 13 small databases into one shared cluster would save roughly
1.6 GiB of RAM, 70m of CPU, and almost no disk. The tradeoffs hit harder than
those savings:

### Volume-level restores couple every tenant

Backups are ZFS dataset snapshots taken by
[Velero schedules](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/velero/velero-schedules.ts),
not per-database logical dumps. Rolling back a bad migration in one app stays a
single-PVC restore only when each app owns its dataset. On a shared cluster,
restoring the volume rolls back every tenant unless an operator recovers into a
scratch cluster and extracts one database with `pg_dump`.

### Disk and connection failures stay contained

Block churn from retained ZFS snapshots once filled an `8Gi` Bugsink dataset to
zero bytes and wedged writes. That incident raised the default volume cap to
`32Gi` in
[`single-app-postgresql.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/postgres/single-app-postgresql.ts).
An app whose snapshots outgrow that sets `volumeSize` in its chart, as Test
Engine does with `96Gi`. A volume can grow in place but never shrink.
Separate clusters keep a runaway query, connection leak, or WAL burst from
stalling unrelated services.

### Security and lifecycle boundaries stay namespace-local

The
[`singleAppDatabase`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/misc/first-party/postgres-database.ts)
helper wires the cluster, operator-generated credential Secret, and
per-namespace `NetworkPolicy` together. A shared cluster would require
cross-namespace database ingress, shared `pg_hba` and role management, and
coordinated restarts or extension changes.

### Boilerplate is already near zero

One construct call renders the cluster, tuned ZFS parameters, Velero backup
labels, and Argo CD delete protection. Per-app clusters also align with
operator-run data layers in
[`delivery-target-policy.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/delivery-target-policy.ts).

## Where the real cost lives

The real cost of separate clusters is operational fan-out, not hardware:

- **Major version upgrades.** Every cluster needs an independent restore drill
  and in-place upgrade when bumping PostgreSQL major versions.
- **Backup pass fan-out.** Each cluster adds another PVC and ZFS snapshot set
  for Velero to process every six hours.
- **Single-node placement.** Every production PostgreSQL pod runs on `torvalds`
  because `liskov` is reserved for CI. That is a property of the
  [two-node topology](/explanation/homelab/overview/), not of cluster count.

## When to revisit this decision

Consolidating would pay off only if the fleet grew to roughly 40 or more small
CRUD apps and annual major-version upgrades or Velero snapshot fan-out became a
noticeable drag. Even then, heavy or critical workloads such as `temporal`,
`woodpecker`, `delivery`, `scout-prod`, and `incidents` should stay on
dedicated clusters, pooling only low-churn internal tools.

## Related

- [About the homelab](/explanation/homelab/overview/) explains the two-node
  topology and memory overcommit policy.
- [Why a hosted service is a construct, a policy test and a checklist](/explanation/homelab/hosted-service-model/)
  covers the first-party construct pattern that `singleAppDatabase` follows.
- [NetworkPolicy enforcement](/explanation/homelab/network-policy-enforcement/)
  explains the namespace-local ingress and egress boundaries.
- [Connect to a homelab database](/how-to/connect-to-a-homelab-database/) shows
  how to open a session against any cluster.
- [Upgrade a homelab PostgreSQL major version](/how-to/upgrade-a-homelab-postgresql-major-version/)
  documents the per-cluster upgrade workflow.
