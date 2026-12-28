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

liskov has 91.49Gi of allocatable memory: its 123.5 GiB less the kubelet's
reservations. Those reservations hold the 16 GiB ZFS ARC, the kernel, the
kubelet and the eviction margin. The memory outside pods already reaches them
under load, so they cannot shrink.

Memory carries a stated overcommit of 8.25Gi, for the RAM workspace pool
below. The pool holds 13Gi outside every container, and three verify pods
need about 62Gi of compute memory; beside the pool, only about 51.25Gi fits.
To keep the overcommit that small, the maintenance queue holds exactly its
worker's request (500m, 1Gi) and the gate queue its four 128Mi gate pods.
With the compute queue full, the other reserves then get 9.25Gi at the
scheduler. When they hold more, an admitted pod waits Pending in the
scheduler until CI pods finish. Over the 7 days to 2026-12-04 that happened
for 16.7% of active CI time, mostly a Delivery Job (8Gi) beside light pods,
so Delivery's reserve is soft while the compute queue is full.

CPU carries a stated overcommit of 1.75 CPU. Every queue full at once, plus
the resident requests, needs 30.44 of liskov's 29 allocatable CPU, and 30.65
once the RAM workspace agents run. Three verify pods with every reserve full
still fit, at 28.44. Only the last 1.5 CPU of small pods beside them can be
oversubscribed, and only while every reserve is full. That never happened in
the 7 days to 2026-12-04: the reserves together held at most 3.5 of their
CPU. A pod admitted past allocatable waits in the scheduler, not on the
node. CI pods never preempt, so nothing running is evicted for them.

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
slack instead, so the compute queue gave up only 6Gi of memory for it.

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
every compute and gate slot in the budget, the RAM workspace pools' included
whenever they have any. It also rejects a workflow routed to a pool with no
agent, which Woodpecker would hold forever. Its pod backstop also includes
compute services, so partially started workflows cannot fill every slot before
a step can run. The legacy pool has zero slots and no agent Deployment.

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
PRs. The cap sits at or above the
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

## Why the RAM workspace pool takes compute memory

liskov also carries a second ZFS pool, `zfspv-pool-ram`, that lives entirely in
memory. It exists to hold the workspaces whose writes wear the CI pool drive
most: verify's build outputs alone are hundreds of gigabytes a day, rebuilt by
every run and thrown away with the workspace.

Talos offers no way to put a block device in RAM. liskov's kernel is built
without zram or the RAM disk driver, and Talos loads only modules signed at its
own build. So a privileged DaemonSet, `ci-ram-pool` in `node-tuning`, creates
the pool at boot on a sparse 24 GiB file inside a 25 GiB tmpfs, using the
host's own `zpool` the way the OpenEBS node plugin does. The file takes memory
only for blocks ZFS has written and not freed: `autotrim` punches freed blocks
back out of it, and zstd-1 compression stores verify's new outputs in about
60% of their size. The pool uses 4 KiB sectors, the size of a memory page, so
every freed block releases whole pages; with 512-byte sectors a freed block
could share its page with live data and keep it. The tmpfs is a gibibyte
larger than the file, so ZFS answers a full pool with ENOSPC to the writer
instead of faulting on its own vdev, and `failmode=continue` returns errors
rather than blocking.

ZFS opens a file vdev from its own kernel threads, which look the path up in
the host's mount namespace rather than the pod's, so the tmpfs has to be the
host's mount. Three choices make it so:

- **Talos owns the directory.** kubelet runs in its own mount namespace, where
  `/var/mnt` is read-only, so it cannot create the mount point the way a
  `DirectoryOrCreate` hostPath asks it to. A Talos user volume of the
  `directory` type creates `/var/mnt/ci-ram-pool` at boot instead, and the pod
  mounts it as `Directory`: a node without it fails the mount loudly rather
  than half-working.
- **The pool directory is a Bidirectional mount of its own.** containerd
  resolves the bind in the host's namespace, where `/var` is shared, so a tmpfs
  the pod mounts on it propagates to the host. It sits outside the pod's view
  of the host root, which is read-only and only receives mounts: a tmpfs
  mounted there would stay in the pod. The host's tmpfs is still visible
  through that view.
- **The host root is read-only and receives the host's mounts.** The pod runs
  the host's own `zpool` through `chroot`, sees the tmpfs where ZFS does, and
  can write nothing else on the host. Because host unmounts reach it too, it
  never pins a stale copy of a CI workspace mount that would make
  `zfs destroy` fail as busy. This is how the OpenEBS node plugin already
  mounts the host on liskov.

The pod does not take the propagation on trust: before it creates or imports
the pool, it requires the tmpfs in PID 1's mount table, the host's own. ZFS
can then reopen the vdev whenever it needs to, and the tmpfs and the pool
outlive the pod; only a reboot unmounts them. The alternatives were weaker: a
kubelet extra mount changes only kubelet's view and restarts it, and leaving
the hostPath type unset relies on containerd silently creating a missing
directory.

That memory belongs to no container, so neither kubelet nor Kueue can see it.
ZFS writes the vdev from kernel threads, which charge the root cgroup, not the
pod's. The DaemonSet's pod therefore requests the budget's `ramPool` memory,
13Gi, and the Kueue configuration test charges it beside every queue and the
requests resident outside Kueue. Together they exceed liskov's allocatable
memory by the budget's stated overcommit (see "How the budget fits liskov"),
which the test holds to within half a GiB of the real need.

The pod only fails, never repairs, when it finds a tmpfs it cannot trust. A
tmpfs of the wrong size would take the 24 GiB sparse vdev and fault the pool
with ENOSPC under load; a vdev that does not import belongs to a destroyed
or foreign pool. Neither can be fixed from a pod. A pod started after the
tmpfs exists is given a bind of the tmpfs itself, so its `umount` drops only
that bind, and only an unmount in the host's mount namespace, or a reboot,
removes the tmpfs. The liskov runbook has that unmount.

The queues overcommit liskov's memory, so after a reboot CI pods can fill the
node before the pool's pod schedules, and a pod that waited for CI to drain
could wait through a whole busy day. The pod therefore gets the one priority
class that may preempt, and only CI: Woodpecker's step pods run at `ci-step`,
the lowest class in the cluster, and the pool's `ci-ram-pool-reclaim` sits just above
it. Delivery's stage Jobs, which fail rather than retry, and mc-sandbox pods
stay at `batch-low`, above the pool, so it can never take their memory, nor any
service's. The cost is one failed CI workflow or two right after a reboot. If
preemption still cannot free the memory, the pod stays Pending and CI keeps
using NVMe workspaces.

The 13Gi covers the measured p90 occupancy (12.3 GiB: the pool's own golden
workspace plus two verifies and the smaller lanes), not the 24 GiB the pool
may fill. Neither way of making the two agree works. A file the size of the
reservation leaves too little free space for any 12Gi workspace claim once
the golden takes its share, because the storage driver admits a claim only
when the pool reports its full size free. Reserving the whole 24 GiB would
raise the stated memory overcommit from 8.25Gi to 19.25Gi, more than the
other reserves' share of the node could absorb.
So the pool may briefly hold more than it reserves, and
`CIRamPoolOverReservation` records it when that lasts 15 minutes.

What the pool holds is measured on the tmpfs, not in ZFS. ZFS's used space
leaves out freed blocks that autotrim has not yet punched back out of the
vdev: it skips extents under 32 KiB, which interleaved small files such as
`node_modules` leave behind, and it batches the rest over minutes. An explicit
`zpool trim` returns most of that, which the CI maintenance coordinator in
Temporal runs on evidence rather than on a timer. The route publisher reports
both the tmpfs's resident bytes and ZFS's allocated bytes, and each
coordinator tick trims once the gap between them reaches 2 GiB above the
residual the previous trim left. Even a trim leaves a residual, the smallest
extents: in a test on liskov, small-file churn left 0.69 times the live data
resident after a full trim. Those pages stay until ZFS reuses the space or a
reboot recreates the pool, so routing judges the pool full on the tmpfs's used
bytes. Any excess lands on CI, never on the pool: kubelet evicts pods that
exceed their requests, and the pool's pod uses almost nothing against its own.

Turning RAM workspaces off is a routing switch, not a capacity rollback. With
the flag off, new workspaces go back to NVMe, but the 13Gi carve, the pool and
its memory stay. Giving the memory back means reverting the carve and the pool,
then destroying the pool by hand, because removing its DaemonSet deletes
nothing on the node. The liskov runbook has the steps.

The pool does not survive a reboot. It is never imported at boot
(`cachefile=none`), and the DaemonSet creates a new, empty one. It never
destroys or recreates a pool that exists: any state but ONLINE fails the pod
loudly and leaves the pool for an operator, and `CIRamPoolUnavailable` fires.
The pool is exempt from the weekly scrub and the general pool-capacity alerts;
its contents are disposable, and its own alerts watch its space.

## RAM workspaces degrade to NVMe, explicitly

A RAM workspace claim uses the `ci-workspace-ram` class and clones the RAM
pool's own golden workspace: ZFS clones only within a pool, so the NVMe golden
cannot serve it. Whether a new claim can go to the pool is decided once, by a
publisher beside the pool. Every 15 seconds it combines the pool's health,
free space and resident memory with the golden workspaces and writes one of
four states to the `ci-workspace-route` ConfigMap:

- `ready`: the pool is ONLINE, has a golden workspace taken on this pool
  generation, has at least 14 GiB free (a workspace's 12Gi quota plus a
  margin), and its tmpfs holds less than the pool's memory reservation.
- `full`: less free space than that, or a tmpfs already holding the whole
  reservation. A first large verify that has grown sends the next claim to
  NVMe instead of letting two of them run the pool out of space. The memory
  check enforces the reservation at admission: ZFS's free space ignores freed
  blocks autotrim has not returned, which still hold memory, so a pool can
  look roomy while liskov carries more than the pool reserved.
- `seeding`: the pool has no golden workspace yet, as after every reboot.
  It lasts until the pool's golden is seeded (see
  [the RAM pool seeds its own golden workspace](#the-ram-pool-seeds-its-own-golden-workspace)).
- `absent`: the pool is missing, not ONLINE, or its status is stale.

A single admission policy routes each claim from that ConfigMap, so no ordering
with the NVMe clone policy matters. In `ready`, the claim clones the RAM golden
and is labelled `ci.sjer.red/workspace-route=ram`. In any other state, or when
the ConfigMap is missing, the claim becomes an ordinary 32Gi `ci-workspace`
claim cloned from the NVMe golden, labelled `nvme-degraded`, with the state and
reason in its `ci.sjer.red/workspace-route-reason` annotation. Guards reject a
RAM claim that is not a 12Gi clone of a RAM golden, and an NVMe claim cloned
from one.

The repository's rule is that missing required infrastructure fails loudly
instead of being papered over by a fallback. This degraded mode is not such a
fallback. The RAM pool is not required for any workflow to be correct: it is a
wear optimization, and the NVMe workspace path it degrades to is the same
fully supported path every other workflow uses. Nothing about the degradation
is silent. Every routed claim carries its route and the state it was decided
in (`ci.sjer.red/workspace-route-state`), and kube-state-metrics exports both.
The flag `woodpecker-ram-workspace-enabled` switches the routing off: the four
workflows go back to `pr` and `main` and their NVMe workspaces. It is not a
capacity rollback. The `ramPool` carve, the RAM agents' slots and the pool's
memory stay until those changes are reverted and the pool is destroyed by hand
(the liskov README's "Roll back and tear down").

The switch-on is a separate step. The flag ships off in production, so the
change that adds it deploys the pool, the RAM golden seed and the RAM agents
without routing any workspace to them. The routing CEL is compiled against
the live API server with a server-side dry run before the routing policy
merges. After the change syncs, the pool must be ONLINE, the RAM golden
seeded and the RAM agents connected, and the canary in the liskov README must
read back what the policy does to ready and absent routes. Only then is the
flag turned on in production.

Routing to NVMe because the pool is `full` is expected, not an incident: at
the measured mix about 15% of claims find the pool full (12% to 36% across the
sizing model's range). So the two kinds of degradation are watched
differently. `CIRamWorkspaceUnavailable` fires when claims go to NVMe for 15
minutes because the pool is `absent` or no route was published, or because it
is `seeding` with no seed under way. Every reboot starts with a seed: the
coordinator recreates the RAM golden claim on the new pool, copies the NVMe
golden into it and snapshots it, which takes longer than 15 minutes. So a
`seeding` claim counts only when that claim is older than liskov's boot. A seed
that has started but then stalls or fails is reported by the coordinator's own
stream alerts, and its expected failures (a reboot mid-seed, a pool briefly
full) retry automatically, up to six times, before the stream blocks. The `full` share is
recorded as `ci_workspace:ram_route_share:ratio6h` and drawn beside the CI pool
writer budgets; `CIRamPoolUndersized` records a capacity finding in the Alerts
ledger, without email, only when more than 36% of at least 20 claims in 6
hours found the pool full. The publisher rewrites the route every 15 seconds,
stamping `publishedAt`, so `CIRamRouteStale` fires when the ConfigMap has not
changed for 15 minutes: the routing policy would otherwise keep applying the
last route it saw.

## RAM workspaces come from their own agents

Woodpecker creates each workflow's workspace claim from its agent's settings,
and the claim carries no workflow labels. The only way to give a workflow a RAM
workspace is therefore to run it on an agent whose claims ask for
`ci-workspace-ram`. Two more agent pools, `pr-ram` and `main-ram`, do exactly
that, with the 12Gi RAM workspace size; the routing policy above then keeps
each claim on the pool or moves it to NVMe.

A RAM agent runs only for a pool the admission budget gives slots, and those
slots come out of the ordinary pool beside it, so the compute total, the pods
backstop and the admission proof are unchanged. The budget gains the two pools
in the same change that routes work to them, so no slot sits idle on an agent
nothing routes to. Like every pool, each requires its own `ci-pool` label, so
it takes only the workflows the generator routes to it.

While `woodpecker-ram-workspace-enabled` is on, the generator routes four
workflows there: `verify`, `sites`, `scout-site-archives` and `tofu-validate`.
Those are the workflows whose workspace writes (build outputs, static-site
builds and regenerated provider bindings) would otherwise land on the CI pool
drive. A pull request's go to `pr-ram` and a main run's to `main-ram`, at their
usual admission priority. Maintenance, benchmark and extended-tier runs, the
gates, and every other workflow keep their NVMe workspaces and their pools.
Turning the flag off sends the four back to `pr` and `main`.

The split follows which of the four each event runs. A pull request runs at
most two, `verify` and `tofu-validate`. The `sites` and `scout-site-archives`
workflows run only on main. The `pr-ram` pool has 4 of the pull requests' 12
slots, enough for both RAM workflows on each of two pull requests. Kueue
admits the pods from those slots against the shared compute budget.

A main push needs only two `main-ram` slots because `verify` finishes before
either archive build starts. The [admission budget](https://raw.githubusercontent.com/shepherdjerred/monorepo/refs/heads/main/packages/homelab/src/cdk8s/src/misc/ci-admission-budget.json)
leaves eight of main's ten slots for other work.

With Delivery registration enabled, the builds can overlap in separate
single-slot groups. [`sites`](https://github.com/shepherdjerred/monorepo/blob/main/packages/woodpecker-config-extension/src/pipeline/lanes/sites.ts)
waits for `resume-build` and the browser checks.
[`scout-site-archives`](https://github.com/shepherdjerred/monorepo/blob/main/packages/woodpecker-config-extension/src/pipeline/lanes/scout.ts)
waits for `images`. [`delivery-publish`](https://github.com/shepherdjerred/monorepo/blob/main/packages/woodpecker-config-extension/src/pipeline/lanes/delivery.ts)
needs both sets of archives. During bootstrap without registration, `sites`
still waits for Scout.

Temporal reads `ci-workspace-golden-ram-enabled` from its own Flags deployment.
The switch enables seeding before Woodpecker starts routing workspaces to the
pool. The flag inventory test requires seeding wherever
`woodpecker-ram-workspace-enabled` is on in production.

A RAM workspace is bounded by its 12Gi quota and by the pool's free space, so a
workflow can fail with ENOSPC where an NVMe workspace would have had room.
Such a failure must not read as a broken test. Each container of a RAM-routed
workflow therefore starts with an EXIT trap. When the container fails and its
workspace is a `zfspv-pool-ram` dataset with under 1 GiB available, the log
ends with one line such as:

```text
RAM workspace out of space: 512 MiB left on zfspv-pool-ram (workspace quota 12Gi). The step most likely failed with ENOSPC, not a test failure; CIRamPoolSpaceLow tracks the pool.
```

The trap never changes the container's exit status and cannot hold it open. A
claim the routing policy moved to NVMe is not on the RAM pool, so it prints
nothing there.

A RAM agent also checks, at every start, that the route it will run under
belongs to the node's current boot. The route ConfigMap survives a reboot, but
the pool, its golden snapshot and every claim on it do not. Until the publisher
runs again, a `ready` route from the previous boot would send new claims to a
snapshot that no longer exists, and they would sit Pending. The publisher
records the node's boot ID with every decision. Each RAM agent's init
container, `workspace-route-boot-gate`, starts the agent at once when the route
is for this boot or does not exist (a missing route already degrades every
claim). Otherwise it degrades the stale route in place, `absent` for this boot
with the NVMe golden, and starts the agent; the publisher's next write takes
the route back. The gate patches only the route version it read, so it never
overwrites a newer publish. It never waits for the pool's own pod: a pool that
cannot start after a reboot (Pending on memory, an image pull, a failed mount)
leaves RAM work running on NVMe instead of stopping it, and
`CIRamPoolUnavailable` and `CIRamRouteStale` report the pool. A failing API
call fails the init container instead of waiting silently.

## Workspaces do not accumulate

Each workflow gets a workspace claim on the `ci-workspace` storage class. The
class deletes the volume with the claim and provisions only on liskov. A class
that retained volumes would grow the CI pool with every build. That is the
disk-full failure the July freezes began with.

A claim that outlives any possible workflow means Woodpecker failed to delete
it. The `ci-workspace-reaper` Temporal Schedule deletes such claims, on the
`ci-workspace` class and on the RAM pool's `ci-workspace-ram` alike, and the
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

## The RAM pool seeds its own golden workspace

ZFS clones only within a pool, so RAM workspaces cannot clone the NVMe golden.
The RAM pool gets its own golden claim, `woodpecker-workspace-golden-ram`, and
its own Temporal maintenance kind, `workspace-golden-ram`. Its pipeline does not
install anything: it syncs the published NVMe golden checkout into the RAM
claim in place, so a RAM workspace starts from exactly the tree an NVMe
workspace does. A missing NVMe golden fails the seed instead of producing an
empty one, and the seed mounts the NVMe golden read-only: an admission policy
makes its mounts read-only and the CI pod guard refuses the step otherwise.

Syncing in place, rather than building a copy beside the live tree and
swapping it in, is what lets the 12Gi claim hold its history. The claim's
quota counts its snapshots. A snapshot of a tree synced in place shares every
unchanged block with the live tree and holds only what the next reseed
rewrote. A swapped-in copy shares nothing with the snapshot of the tree it
replaced, so each reseed briefly needed about twice the tree.

The kind's fingerprint is the selected NVMe snapshot plus the RAM pool's GUID.
The RAM golden is therefore seeded again exactly when it goes stale: after every
NVMe golden refresh, and after every reboot, which recreates the pool with a
new GUID and an empty dataset. It is a separate kind, not a step of the NVMe
refresh, so a RAM failure blocks only itself. A failed seed leaves RAM
workspaces on the previous RAM golden, or degraded to NVMe after a reboot, and
the NVMe golden refreshing as before.

Temporal, not ArgoCD, owns the RAM golden claim. After a reboot the old claim
still exists but its dataset is gone with the old pool, and nothing declarative
can tell the two apart. Temporal records the pool GUID on the claim when it
creates it, and before each seed it deletes a claim from an earlier pool and
creates a new one on the live pool. Its snapshot is selected in the
`ci-workspace-golden-ram` ConfigMap together with that GUID, and the route
publisher reports `ready` only while the GUID is the live pool's. As on NVMe,
the selected RAM snapshot and its predecessor are kept, and so is any older
one that a Pending or Bound claim still names as its source. A claim admitted
just before a reseed swaps the selection is provisioned from the snapshot it
was given; deleting that snapshot first would leave the claim, and its
workflow, hanging. A superseded snapshot still lingers until its clones are
deleted.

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
- RAM workspace pool: `resources/ci-ram-pool.ts`, its alerts in
  `resources/monitoring/monitoring/rules/storage/ci-ram-pool.ts`, and the
  runbook in `packages/homelab/src/talos/liskov/README.md`
- Golden workspace clone policy:
  `resources/woodpecker/workspace-clone-policy.ts`
- RAM workspace route publisher and routing policy:
  `resources/woodpecker/workspace-route.ts`; the agent boot gate:
  `resources/woodpecker/workspace-route-boot-gate.ts`
- RAM workspace agent pools: `resources/woodpecker/agent.ts`
- Which workflows take a RAM workspace, and the ENOSPC trap:
  `packages/woodpecker-config-extension/src/pipeline/routing.ts` and
  `emit.ts`, with the explanation in `ci/scripts/ram-workspace-enospc.sh`
- Golden refresh and snapshot:
  `packages/temporal/src/activities/maintenance/ci-workspace-golden.ts`
- RAM golden claim, seed candidate, and snapshot:
  `packages/temporal/src/activities/maintenance/ci-workspace-golden-ram.ts`,
  copied by `ci/scripts/publish-workspace-golden-ram.ts`
- RAM pool trim decision and activity:
  `packages/temporal/src/shared/ci-ram-pool-trim.ts` and
  `packages/temporal/src/activities/maintenance/ci-ram-pool-trim.ts`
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
