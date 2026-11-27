---
title: Why CI jobs queue instead of failing
description: Kueue admits CI pods by resource fit, so pressure waits outside the node rather than piling onto it.
sidebar:
  order: 5
---

Kueue holds CI pods until their requests fit liskov's budget, with separate
reserves for short PR checks and for review and completion gates. Delivery's
executor Jobs have a reserve of their own beside that budget.

The [admission budget](https://raw.githubusercontent.com/shepherdjerred/monorepo/refs/heads/main/packages/homelab/src/cdk8s/src/misc/ci-admission-budget.json)
divides the existing capacity between computation, light checks, and gates.
Woodpecker's workflow caps limit concurrency within each pool. The
[pool and queue reference](/reference/ci-admission-queues/) lists every
pool's slots and every queue's quota.

```mermaid
flowchart TB
  accTitle: CI resource admission
  accDescr: Woodpecker agents create pods in the woodpecker-ci namespace. Compute pods use the default queue, short service-free PR checks use a reserved light queue, and review and completion pools use a separate gate reserve. All three queues admit pods onto liskov. The control plane lives in a namespace Kueue never touches.

  subgraph CP[woodpecker namespace]
    WP[Woodpecker agent pools]
  end
  subgraph CI[woodpecker-ci namespace]
    POD[Compute pods]
    LIGHT[Short PR check pods]
    GATE[Review and completion pods]
  end
  WP -->|creates| POD
  WP -->|creates| LIGHT
  WP -->|creates| GATE
  POD -->|gated| CQ[ClusterQueue woodpecker]
  LIGHT -->|gated| LQ[ClusterQueue woodpecker-light]
  GATE -->|gated| GQ[ClusterQueue woodpecker-gates]
  CQ -->|admitted| NODE[liskov]
  LQ -->|admitted| NODE
  GQ -->|admitted| NODE
  CQ -.->|waits when full| POD
```

## The problem with counting jobs

A count cannot tell a lint step from a cold Docker build. The July 2026
freezes proved it: nine concurrent jobs locked up a node. Lowering the cap did
not help, because the cap never bounded what each job consumed.

A count therefore either wastes the node or oversubscribes it. Oversubscription
surfaces as scheduling churn, then kubelet eviction. It looks like flaky CI
rather than a capacity problem.

## Admitting by resources instead

Kueue meters CPU, memory, and ephemeral storage across three CI queues.
Their combined budget is sized to liskov's allocatable capacity, as the
next section explains.
The [queue definitions](https://raw.githubusercontent.com/shepherdjerred/monorepo/refs/heads/main/packages/homelab/src/cdk8s/src/resources/kueue-config.ts)
derive every queue from the admission budget.

A pod that does not fit is held behind a scheduling gate. It exists, but the
scheduler and the kubelet ignore it. There is no churn, and nothing to evict.
It waits until other CI work finishes.

Ephemeral storage is in the budget deliberately. A build that fills the node's
disk makes the kubelet evict _other_ pods. Metering it makes disk a scheduling
constraint instead of an afterthought.

Woodpecker's per-pool workflow caps sit above Kueue's admission on purpose.
An agent holds a workflow's slot while Kueue gates its pod, so a cap tight
enough to bind would put PR work back into the agent's first-in-first-out
queue. The pull-request cap is sized so Kueue usually orders that wait
instead: it admits a small pod past a blocked head, and ready PRs outrank
drafts. Under a burst of verify work, that was not enough. Short checks
therefore have their own pool, below.

## How the budget fits liskov

Kueue admits against each queue alone. The scheduler then places the pod
against the node's allocatable capacity, which counts every pod's requests.
So the queues together, plus the requests of pods outside Kueue, decide
whether an admitted pod can start at once. Outside Kueue sit buildkitd, the
Woodpecker agents and the node daemons, about 1.9 CPU and 7Gi.

Memory has no slack to give. Every queue, those resident requests and any
RAM workspace pool must fit liskov's 91.49Gi of allocatable memory. That is
liskov's 123.5 GiB less the kubelet's reservations. Those reservations hold
the 16 GiB ZFS ARC, the kernel, the kubelet and the eviction margin. The
memory outside pods already reaches them under load, so they cannot shrink.

CPU carries a small, stated overcommit of 2 CPU. Every queue full at once,
plus the resident requests, needs 30.93 of liskov's 29 allocatable CPU.
Three verify pods with every reserve full still fit, at 28.93. Only the
last 2 CPU of small pods beside them can be oversubscribed, and only while
every reserve is full. That never happened in the 7 days to 2026-12-04:
the reserves together held at most 3.5 of their 6 CPU. A pod admitted past
allocatable would wait in the scheduler, not on the node. Every CI pod runs
at `batch-low`, which never preempts, so nothing running is evicted for it.

The overcommit is stated in the budget, not left as slack. The fit test
requires each stated value to cover what every queue full at once needs,
and to exceed it by at most half a CPU or half a GiB. A queue that grows
therefore fails the test until the stated overcommit grows with it.

### Why three verify pods

CPU decides how many verify pods run at once. A verify pod requests 7 CPU,
so the 23-CPU compute queue holds three, never four. With 8 CPU and a
21-CPU queue only two fitted. In an ordinary burst of agent pull requests
on 2026-12-03, verify pods then waited a median of 24 minutes to start,
while liskov averaged 20 of its 32 cores busy.

Four would not fit liskov. A running verify uses about 7 cores. When halved
CPU requests let five run at once, liskov ran 79-93% busy and unrelated
steps timed out. Three load liskov about as the 23-CPU queue did on
2026-11-28: 87% busy, with no restarts or out-of-memory kills.

## Why short checks have their own pool

Kueue could order PR pods, but not the agent slots in front of them. Each
verify reserves several CPUs. When verifies filled the compute queue, gated
verify workflows still held most of the 12 `pr` slots. A one-minute scanner
then waited for a slot behind them. Over the 72 hours to 2026-11-27,
`trivy`, `semgrep`, `trmnl-validate` and the draft preflight ran for about a
minute each. They waited a median of 20 minutes to over three hours to start.

The [routing](https://github.com/shepherdjerred/monorepo/blob/main/packages/woodpecker-config-extension/src/pipeline/routing.ts)
now sends a PR workflow to the `pr-light` agent when it has no services and
every container is in the light, scanner or contained tier. Those tiers are
small and tightly limited. Verify, browser, Gradle, Cargo, medium builds, the
dry-run rehearsal and anything with a service stay in `pr`. A main push keeps
the same workflows in the main pool, since main already has its own slots.

The light pool's pods join their own `woodpecker-light` queue, and that
queue holds every slot at once. A workflow runs its clone pods and then its
step one at a time. So a slot needs only its largest pod: 500m of CPU for a
contained step, 2Gi of memory for the checkout, and 2Gi of ephemeral storage.
Four slots need 2 CPU, 8Gi and 8Gi. The
[admission proof](https://github.com/shepherdjerred/monorepo/blob/main/scripts/checks/ci/check-ci-admission-budget.ts)
checks exactly that against the generated pipeline, checkout included.
Kueue therefore never gates a light pod. A light check waits only for one of
four slots, each held for about a minute.

Four is the smallest slot count that meets a one-minute start. Replaying the
same 72 hours of light-check arrivals, three slots left the 90th percentile
waiting 77 seconds, and four cut it to 19. The reserve's CPU came out of the
compute queue. Its ephemeral storage and 2Gi of its memory came from node
slack instead. That keeps room in the compute queue for a browser pod beside
three verify pods.

### Why the light queue lends nothing

Kueue lends idle quota only inside a cohort. With preemption off, a lender
gets its quota back only when the borrower's pod finishes. A verify pod that
borrowed the light reserve would hold it for a 5 to 30 minute run. The light
checks would then be gated behind verify again, which is the wait this pool
removes. The idle reserve is the price instead. Over those 72 hours the light
checks kept about 0.2 of the four slots busy on average. About 1.9 of the
reserve's 2 CPU therefore sat idle, in exchange for a 19-second p90 start.

## Why gates have reserved capacity

A review poller can occupy a workflow slot while waiting for an external
provider. A completion check can then queue behind work from newer PRs.
The developer waits even after the expensive checks have finished.

The [agent pools](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/woodpecker/agent.ts)
give PR execution, short PR checks, main releases, maintenance, reviews, and
completion separate workflow caps. Review and completion share a small resource reserve but have
separate agents. A backlog of review polls therefore cannot consume the
completion slot.

Mandatory agent labels keep a pool from taking unrelated workflows.
All generated workflows use their assigned pool. The admission proof covers
every compute and gate slot in the budget. It also rejects a workflow routed
to a pool with no agent, which Woodpecker would hold forever. Its pod backstop
also includes compute services, so partially started workflows cannot fill
every slot before a step can run. The legacy pool has zero slots and no agent
Deployment.

The reserve slightly reduces compute capacity. It buys predictable access for
short verdict checks without increasing the total CPU, memory, or ephemeral
storage budget. Gate workflows need no checkout or services, so their workspace
claims are smaller too.

## Why maintenance has its own agent

Temporal dispatches CI maintenance as manual pipelines on main. These refresh
the golden workspace, the CI images, and the workspace seeds, and refine
release notes. They used to share the `pr` agent at the lowest priority.

Kueue priority could not help them. The wait was in the `pr` agent's
first-in-first-out queue, before any pod existed. With hundreds of PR workflows
pending, a golden refresh waited hours. Every workspace cloned from the stale
golden snapshot then rewrote what had changed since, which made a stale golden
the largest avoidable writer on the CI pool.

The [routing](https://github.com/shepherdjerred/monorepo/blob/main/packages/woodpecker-config-extension/src/pipeline/routing.ts)
now sends maintenance to a one-slot `maintenance` agent. An agent picks up a
request as soon as the previous one finishes, whatever the PR backlog. Its
pods still share the compute queue, so they are admitted at main's priority.
At draft priority they would wait behind every queued ready PR pod.

Main's priority is safe here. Maintenance runs once to a few times a day, and
its pool runs one workflow at a time. Kueue never preempts, so maintenance
only moves ahead of waiting work and never evicts running work. It takes no
slot from main's agent either. Benchmarks, reproductions, and the extended
tier remain background work in the `pr` pool at draft priority.

The slot adds one workflow, not resources. The compute quota is unchanged.
The maintenance agent takes only maintenance workflows, and none of them
starts a service. The proof therefore charges its slot only for maintenance
workflows' services, never a PR's. Maintenance workspaces keep the compute
size, so they clone the golden snapshot too.

This pool is unrelated to the Temporal maintenance worker below. That worker is
a long-running pod with its own small Kueue queue. The maintenance pipelines
use the shared compute queue.

## Why Delivery Jobs have their own reserve

Delivery runs its executor stages as [Jobs](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/lib/delivery/job-manifest.ts)
on liskov. Each Job requests two CPUs, 8Gi of memory, and 32Gi of scratch
storage.

Those Jobs used to queue with CI. Their `batch-low` pod priority already
outranked every CI priority, so a waiting Job sat at the head of the queue.
Priority orders waiting work, but it reserves nothing. Without preemption,
Kueue admits smaller CI pods past a head that does not fit. Under steady CI
load, a Delivery Job waited until enough CI happened to finish at once.

Delivery's [ClusterQueue](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/kueue-config.ts)
now holds exactly one Job's requests, and it joins no cohort. CI cannot borrow
the idle slot, so a Delivery Job never waits for CI.
Delivery cannot borrow CI quota either, so CI keeps its whole budget. CI's
scratch quota never fitted two Delivery Jobs, so one slot keeps Delivery's
existing concurrency. The slot sits beside the CI budget, so the CI compute
memory quota in the
[admission budget](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/misc/ci-admission-budget.json)
gives up the Job's 8Gi. Every queue plus buildkitd then stays under liskov's
allocatable memory, which is what lets an admitted Job schedule at once.

## Admission priority does not preempt production

The queues define workload priorities for main releases, ready PRs, and drafts,
in that order. CI maintenance shares main's priority. These priorities order
waiting work inside Kueue.
They leave every CI pod at the existing Kubernetes `batch-low` priority.
Preemption remains disabled, so priority never cancels an admitted CI pod.

## Coalescing main bursts without starving releases

Priority orders the queue, but rapid merges can still stack dozens of `main`
pushes behind the pool cap. Unconditional push auto-cancellation is worse.
Canceling every older `main` run discards near-complete verification and aborts
active image or chart publication. Continuous merges would leave `main` without
a finished verdict.

The [configuration extension](https://github.com/shepherdjerred/monorepo/blob/main/packages/woodpecker-config-extension/src/app.ts)
coalesces only pre-publication `main` pushes instead. Once any default-branch
publication step in the [pipeline graph](https://github.com/shepherdjerred/monorepo/blob/main/packages/woodpecker-config-extension/src/pipeline/steps.ts)
starts, that pipeline runs to completion untouched. When no active `main` run
has reached publication yet, the oldest running pipeline is also preserved so
the verification clock never resets. Older queued pushes cancel only after
GitHub commit ancestry proves the newer commit is strictly ahead, keeping at
most three active `main` runs at once.

## Why CI has its own namespace

Woodpecker creates bare pods, not Jobs, so admission uses Kueue's pod
integration. That integration can only be scoped by namespace, and it gates
every pod in one. It also fails closed: while Kueue is down, pod creation
there fails.

That is right for CI and wrong for anything that must restart unattended. So
the control plane (server, agent, configuration extension, database) lives in
`woodpecker`, which Kueue never manages. CI pods, their caches, and their
credentials live in `woodpecker-ci`. A Kueue outage fails CI loudly and leaves
the control plane alone.

The maintenance worker shares `woodpecker-ci` because it mounts the caches.
It has its own small queue, so it never holds CI quota.

## Every pod is its own workload

Woodpecker runs a workflow as separate pods: a clone, then its services and
step together. Kueue admits each one alone. That creates one hazard: services
are admitted before their step and hold quota while it waits. Enough waiting
workflows could hold everything, with no step able to start.

A root check, `check-ci-admission-budget.ts`, rules that out. It proves that
every in-flight workflow's services plus the largest step always fit the
budget. Most services use the small `SERVICE_TIER`. Paper needs a larger
reservation, so its workflow has a shared concurrency cap across agents and
PRs. The `docker-e2e` lane's Tempo and MinIO have a cap too, so their held
quota stays bounded however many PRs run it. Each cap sits at or above the
most that ran at once, so the proof accounts for it without reducing the
checks.

Kueue never preempts CI. It stops a plain pod by deleting it, and Woodpecker
reports a pod that vanishes mid-step as a success.

## Guards against a misplaced pod

Placement, priority, and requests come from three different layers: the
agent's pod defaults, the pipeline generator, and a namespace `LimitRange`.
Woodpecker gives its clone and service pods nothing a step declares. Without
the agent defaults, a clone would land on the production node. The workspace
claim would bind there with it.

An admission policy, `woodpecker-ci-pod-guard`, rejects any CI pod that is
not pinned to liskov, not at `batch-low` priority, or missing requests and
limits. A regression in any layer becomes a failed step, not CI on torvalds.

## Why RAM scratch consumes admission capacity

When its flag is on, the verify, OpenTofu validation and browser lanes keep
temporary files in bounded RAM storage. Verify also keeps its private Gradle
home there. The checkout and reports remain on the workflow's persistent volume.
Clone pods and service pods keep their existing storage.

RAM storage competes with compilers and test processes for container memory.
Each lane's profile adds its entire storage allowance to the limit, so a full
scratch volume never squeezes the process. The request stays the lane's
measured peak with its RAM storage included. Kueue therefore reserves what
the lane really uses, and other lanes wait instead of overcommitting the node.
The [scratch admission policy](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/woodpecker/ram-scratch-policy.ts)
rejects a marked pod unless it is the single execution container of the lane
its profile names.

This trades admission capacity for fewer scratch writes.
It does not establish an SSD endurance improvement by itself.
That requires successful builds, measured physical writes, and representative
production workload observations.

## Workspaces do not accumulate

Each workflow gets a workspace claim on the `ci-workspace` storage class. The
class deletes the volume with the claim and provisions only on liskov. A class
that retained volumes would grow the CI pool with every build. That is the
disk-full failure the July freezes began with.

A claim that outlives any possible workflow means Woodpecker failed to delete
it. The `ci-workspace-reaper` Temporal Schedule deletes such claims, and the
terminal step pods left with them, every 15 minutes. The
`WoodpeckerWorkspaceClaimLeaked` alert fires only when a leak survives two
hours past that age, which means the reaper is paused or failing.

## Workspaces start as clones

Filling an empty workspace dominated the CI pool's writes. Every workflow
checked out about 1 GB of Git objects and installed a 5.7 GB dependency tree
into its own new volume. That is about 1,300 times a day against a drive
budgeted for 600 GB a day.

A workspace now starts as a ZFS clone of a golden workspace instead. The
golden workspace is a verified main checkout with its dependencies installed.
A Temporal maintenance kind refreshes it when dependency inputs change, and
at least daily, then snapshots it. A mutating admission policy gives each new
workspace claim that snapshot as its data source. The clone costs constant
time and writes nothing until the workflow changes a file. Checkout then
moves the clone to the requested commit, writing only the files that differ.
Each lane's own frozen install still decides its dependencies. The snapshot
also carries The Storm's locked Python environment, which verify's `uv run
--locked` leaves untouched until its lockfile changes.

The policy's parameter is a ConfigMap Temporal owns. Emptying it makes new
workspaces start empty again; no workflow depends on a clone. Gate workspaces
never clone, because the ZFS driver only clones into a claim of the
snapshot's exact size. That is also why the
[workspace size](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/misc/storage/storage-classes.ts)
is a whole number of GiB. ZFS rounds a volume up to whole GiB, so a decimal
size leaves the snapshot larger than the claims that clone it. The CSI
provisioner refuses those clones.
[Temporal](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/activities/maintenance/ci-workspace-golden.ts)
selects a snapshot only when its restore size is the workspace size, and
records that size in the parameter. The
[policy](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/woodpecker/workspace-clone-policy.ts)
clones only when the recorded size matches.
A snapshot that still has clones cannot be destroyed, so superseded snapshots
linger until their workspaces are deleted.

## What is watched

Prometheus scrapes Kueue's controller through a ServiceMonitor in
`kueue-system`. Sustained pending workloads mean the budget is too small for
the work. Gated time counts against the workflow timeout, so the backlog alert
fires well before that. Separate memory alerts watch for liskov approaching
kubelet eviction, whatever the queue says.

## Where to look

- Kueue chart and controller config:
  `resources/argo-applications/platform/kueue.ts`
- Queues and quota: `resources/kueue-config.ts` and
  `misc/ci-admission-budget.json`
- Delivery Job queue and requests:
  `packages/homelab/src/delivery-stage-admission.ts`
- CI namespace, `LimitRange`, and default service account:
  `resources/woodpecker/ci-namespace.ts`
- Pod guard: `resources/woodpecker/ci-pod-guard.ts`
- Agent pod defaults: `resources/woodpecker/agent.ts`
- Agent pool routing:
  `packages/woodpecker-config-extension/src/pipeline/routing.ts`
- Workspace class: `misc/storage/storage-classes.ts`
- Golden workspace clone policy:
  `resources/woodpecker/workspace-clone-policy.ts`
- Golden refresh and snapshot:
  `packages/temporal/src/activities/maintenance/ci-workspace-golden.ts`
- Per-step resource tiers:
  `packages/woodpecker-config-extension/src/pipeline/tiers.ts`
- Main burst coalescing:
  `packages/woodpecker-config-extension/src/supersede/superseded-main.ts`
- Budget proof: `scripts/checks/ci/check-ci-admission-budget.ts`
- Queue, workspace, and liskov memory alerts:
  `resources/monitoring/monitoring/rules/woodpecker.ts` and
  `resources/monitoring/monitoring/rules/platform/resource-monitoring-liskov.ts`

## Related

- [CI agent pool and admission queue reference](/reference/ci-admission-queues/)
  — every pool's slots and every queue's quota
- [About the homelab](/explanation/homelab/overview/) — why liskov is CI-only
