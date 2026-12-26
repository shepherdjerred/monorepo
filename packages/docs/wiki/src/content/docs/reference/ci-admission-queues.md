---
title: CI agent pool and admission queue reference
description: Each Woodpecker agent pool's slots, queue and workloads, each Kueue ClusterQueue's quota on liskov, the admission priorities, and the node totals they must fit.
sidebar:
  order: 10
---

Every CI workflow runs on one Woodpecker agent pool, and every pod it creates
waits in one Kueue ClusterQueue on liskov. The
[admission budget](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/misc/ci-admission-budget.json)
is the source for the CI figures below.
[Why CI jobs queue instead of failing](/explanation/homelab/ci-admission/)
explains the design.

## Agent pools

[Routing](https://github.com/shepherdjerred/monorepo/blob/main/packages/woodpecker-config-extension/src/pipeline/routing.ts)
labels each workflow with one pool. Each
[agent](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/woodpecker/agent.ts)
takes only workflows with its mandatory `ci-pool` label.

| Pool          | Takes                                                                                          | Slots | LocalQueue | Workspace |
| ------------- | ---------------------------------------------------------------------------------------------- | ----: | ---------- | --------- |
| `pr`          | Every other PR workflow; benchmarks, reproductions and the extended tier                       |    12 | `default`  | 64Gi      |
| `pr-light`    | PR workflows with no services whose every container is in the light, scanner or contained tier |     4 | `ci-light` | 64Gi      |
| `main`        | Pushes and manual runs on the default branch                                                   |    10 | `default`  | 64Gi      |
| `maintenance` | Temporal-dispatched CI maintenance (`CI_MAINTENANCE_KIND`)                                     |     1 | `default`  | 64Gi      |
| `review`      | Review gates                                                                                   |     3 | `ci-gates` | 1G        |
| `completion`  | The checkout-free `ci-complete` verdict on the trusted gate image                              |     1 | `ci-gates` | 1G        |

The slots total 31 (`maxWorkflows`). Today `pr-light` takes `trivy`, `semgrep`,
and `draft-preflight`.

## Kueue ClusterQueues

[Kueue's configuration](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/kueue-config.ts)
builds these queues. None joins a cohort, so none lends or borrows quota.
Preemption is `Never` on all of them.

| ClusterQueue             | LocalQueue       | CPU | Memory | Ephemeral | Pods | Admits                              |
| ------------------------ | ---------------- | --: | -----: | --------: | ---: | ----------------------------------- |
| `woodpecker`             | `default`        |  23 |   64Gi |      56Gi |   69 | `pr`, `main` and `maintenance` pods |
| `woodpecker-light`       | `ci-light`       |   2 |    8Gi |       8Gi |    4 | `pr-light` pods                     |
| `woodpecker-gates`       | `ci-gates`       |   1 |    2Gi |       4Gi |    4 | `review` and `completion` pods      |
| `woodpecker-maintenance` | `ci-maintenance` |   1 |    2Gi |       2Gi |    1 | The Temporal maintenance worker     |
| `delivery`               | `delivery`       |   2 |    8Gi |      32Gi |    1 | One Delivery executor stage Job     |

Delivery's two Job namespaces each have a `delivery` LocalQueue for stage
Jobs and a `default` LocalQueue on `woodpecker`. The `woodpecker` pods quota
is three pods per slot: a step and up to two services. Its CPU fits three
verify pods at 7 CPU each and never four, with 2 CPU beside them. The
`woodpecker-light` quota holds every `pr-light` slot's largest pod at once:
four slots of 500m CPU, a 2Gi checkout and 2Gi of ephemeral storage.

## Admission priorities

| WorkloadPriorityClass | Value | Workloads                   |
| --------------------- | ----: | --------------------------- |
| `ci-main`             |   300 | Main pipelines; maintenance |
| `ci-ready`            |   200 | Ready PRs                   |
| `ci-draft`            |   100 | Drafts; background work     |

Every CI pod keeps the Kubernetes `batch-low` priority.

## Shared concurrency caps

| Workflow              | Group                 | Limit | Bounds                                        |
| --------------------- | --------------------- | ----: | --------------------------------------------- |
| `paper-smoke-nightly` | `paper-smoke-nightly` |     1 | Paper and the brain held while the step waits |
| `paper-e2e-nightly`   | `paper-e2e-nightly`   |     1 | The same, for the gameplay suite              |
| `paper-full-nightly`  | `paper-full-nightly`  |     1 | The same, with an 8 GiB Paper server          |

A cap applies across every agent, PR and main push.
[`check-ci-admission-budget.ts`](https://github.com/shepherdjerred/monorepo/blob/main/scripts/checks/ci/check-ci-admission-budget.ts)
counts only the capped number of held service sets.

## Node totals

[`kueue-config.test.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/kueue-config.test.ts)
holds these sums to liskov's allocatable capacity plus the
[budget's](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/misc/ci-admission-budget.json)
stated `nodeOvercommit`. The test derives the resident requests from the
rendered Woodpecker agents and buildkitd, plus the node daemons' requests
read on 2026-12-04. The RAM pool column is the budget's `ramPool`.

| Resource  | Every queue | Resident requests outside Kueue | RAM pool | Allocatable | Stated overcommit |
| --------- | ----------: | ------------------------------: | -------: | ----------: | ----------------: |
| CPU       |          29 |                            1.93 |        — |          29 |                 2 |
| Memory    |        84Gi |                          6.96Gi |      0Gi |     91.49Gi |                 0 |
| Ephemeral |       102Gi |                               — |        — |     836 GiB |                 0 |

Each stated overcommit must cover the need and exceed it by at most 0.5 CPU
or 0.5Gi. The CPU overcommit applies only while every reserve is full at once. Three
verify pods (21 CPU), every reserve (6) and the resident requests (1.93)
need 28.93 CPU. The reserves together held at most 3.5 CPU over the 7 days
to 2026-12-04, so a full compute queue then needed 28.43.

The sums cover the source quotas only. A queue quota changed by hand on the
cluster is outside them until ArgoCD restores the source value.

## Related

- [Why CI jobs queue instead of failing](/explanation/homelab/ci-admission/)
- [CI test tier reference](/reference/ci-test-tiers/)
