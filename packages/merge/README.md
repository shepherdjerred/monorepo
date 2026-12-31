# Merge

Merge runs inside Hub. It owns PostgreSQL reservations, attempt history and
the read-only queue at `/merge`. Temporal drives the worker and owns access to
the GitHub writer. The [shared API contract](../ops-model/src/merge/index.ts)
defines requests, receipts and status.

## Queue and retries

Submit one PR or one complete ordered GitHub stack. The caller supplies a
UUID request ID and each member's exact head SHA. Replaying an identical
request returns current status. Reusing the ID with different input returns 409. Concurrent submissions of the same work share one batch ID, such as
`MB-123`. A PR cannot be reserved by two batches.

In Hub, open **Map** and select a PR. Follow the connectors from a submission
to its group of changes (a train), through the shared merge step and into
checks on main. Groups can run checks in parallel. Only one can merge at a
time. When a shared check fails, Hub can split the group and test smaller
groups. A split alone does not establish which PR caused the failure.

The history below the map follows the selected PR through splits and retries.
A pass on an earlier version of main stays visible when main changes and the
group needs fresh checks. Select **Timeline** to compare runs on a shared
clock or elapsed scale. Approximate intervals use Hub observations. Points
mark individual events. **Published** means the exact main run passed and
registered with Delivery. Each service deploys separately.

Select a run for its evidence or **Details** for the submitted revisions,
CI links and attempt timings. An agent link opens its focused graph with the
PR selected. **Glossary** explains terms and when the next group can merge.

For a failed check, repair the affected PR and publish the updated stack
before using **Copy retry command**. Confirm the batch ID and attempt with
`toolkit merge status MB-123`. Running the copied command in a terminal
pins the published heads for another full check. `--expected-attempt`
prevents an outdated retry. If the attempt has changed, inspect it again.
Investigate an unconfirmed merge or a main CI failure without retrying.

| Operator endpoint under `/api/merge/v1` | Behavior                                                                                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /`                                | Reserve one PR or a declared stack of 2–15 PRs.                                                                                             |
| `GET /activity?batch=MB-123`            | Read a consistent snapshot of submissions, trains and run history. The optional batch includes its older trains outside the recent window.  |
| `GET /?needsAction=true`                | List actionable batches. Omit the filter for the queue and recent completions. Responses include up to 200 records and indicate truncation. |
| `GET /:id`                              | Read the latest attempt, queue position, frozen revisions and evidence.                                                                     |
| `GET /:id?after=N`                      | Wait up to ten seconds for an actionable attempt newer than N or any terminal status. The client resumes waiting on a nonmatching snapshot. |
| `POST /:id/retry`                       | Restart a blocked attempt with the same ordered PR numbers and optionally refreshed heads.                                                  |
| `POST /:id/cancel`                      | Release the reservation before dispatch. A batch in a Merge Train can leave only while the train waits to assemble.                         |
| `POST /:id/prioritize`                  | Request priority once for an eligible, unassigned attempt. Returns the request ID and its acceptance and expiry times.                      |
| `GET /:id/timing`                       | Read timing for every attempt, including failures.                                                                                          |

Retry and cancel require `expectedAttempt` and a new request ID. A failed
check keeps the members together for repair but frees the dispatch slot.
Incident priority applies only to one repair PR linked by the current
commander of an open `main-ci` incident. Hub verifies that grant at
submission, preparation and dispatch. Priority leaves the other checks intact.

An operator can request earlier admission for a routine batch with
`toolkit merge prioritize MB-123 --expected-attempt 2 --reason "Restore image publishing"`.
Hub records the operator, reason, request ID and ordered heads. The batch keeps
its queue position and checks. New requests expire after three hours. The
first train assignment consumes priority even if the train later defers the
batch. Replaying a request returns its original receipt and expiry. Hub
refuses a second request for the same attempt, even after expiry.

With `trainFirst` enabled, regular admission considers requests in acceptance
order, then fills the remaining places in queue order. Priority can use at most
four batches and half of each batch and PR limit, rounded down. The oldest
eligible stack keeps its place if moving a request ahead of it would split it.
Incident recovery goes first. Spare slots, split children and active trains keep
their normal scheduling.

## Merge Trains

Waiting batches are grouped into a Merge Train: one commit on
`merge-train/MT-N-aM` that combines them on current main and gets one full CI
run. By default one train verifies at a time. Only one train can land at a time.

With `maxParallelTrains: 2` and `speculativeOverlap` enabled, a regular train
can share the second slot before its first verification poll if at least
four PRs in two or more batches survived assembly. A three-PR stack and one
other PR qualify. A single four-PR stack stays on its own.
The scheduler takes two or three PRs from the oldest
eligible batches with no train history. A third PR requires a normal PR limit
of at least six. A third batch also requires a batch limit of at least six.
The scheduler takes the oldest whole batches that fit. If this gives it
at least two PRs, it stops at the first stack that would overflow a limit.

If a stack would leave the slot idle and two full groups of fresh batches
are waiting, the scheduler looks ahead by one group. It skips only stacks
that cannot fit and stops once it has at least two PRs. For example, with
room for two batches and three PRs, a queue of one, four, one and one PRs
gives the slot the first and third batches. The four-PR stack keeps its
place in the regular queue. If fewer than two PRs fit, the slot stays free.
The group gets its own full CI run and the first train keeps its scheduled poll.

When a train splits, a worker starts assembling or verifying one half first.
If the train has yet to share, the waiting half can yield the second slot
once to the oldest eligible batches with no train history. This group
takes up to half the usual batch and PR limits,
each rounded down and bounded between one and four. The first stack stays
together even if it exceeds that PR limit. The scheduler takes what is ready
immediately. If nothing qualifies, the other half starts.

Further splits, including a split of that new group, cannot admit another
group. When just one half remains active, a single first-time batch can
still use the idle slot. If another train has already landed a commit on
the same base, the scheduler lets the remaining check finish before it
admits fresh work. This protects a necessary retry from being overtaken
again. Regular groups still take the oldest eligible batches, including
repairs.

With two slots, a split that needs a new base during verification or
landing keeps its original place among waiting splits. A newer split can
still use the other slot. The retry must pass again on the new base.
The order of incident work and admitted first-time groups stays the same.

When one train lands, a pass on the old main requires fresh verification.
On the first two attempts, the worker can restart a run up to 270 seconds old
as soon as it confirms the other train landed. Verification must still be in
progress with no error and the attribution check must have passed if required.
The worker checks the run again before canceling it. Older runs keep going so
their failures can guide repairs. Incident recovery keeps priority.

With `trainFirst`, a regular train that loses some batches during initial
assembly can refill once before creating the CI branch. Hub examines the
next four eligible batches in queue order and takes whole stacks that fit
both limits. A stack too large for a vacancy stays in line. The remaining
batches keep their order and the worker rebuilds the entire group on current
main. Only that final commit starts CI. The worker and Hub must both support
refill. Recovery, spare groups, split children and retries cannot refill.

In train-first mode the worker uses idle time during verification to recheck
PRs waiting for the next train. After a minute without other batch activity,
it looks at the first group of eligible batches, up to eight. It repeats
read-only preparation for the oldest single PR or two-PR stack that qualified
on an older base before the current assembly. A stack keeps both pinned heads
in order. If main advances during preparation, the worker checks the whole
batch again. Larger stacks, automatic groups, producer submissions and
recovery work are excluded. A changed head or a confirmed conflict can reach
the owner before assembly. A retry still has to pin the new head. Rechecking
preserves the original position and leaves all assembly and landing checks in place.

On the first split of a non-incident train with at least three batches, the
worker can suggest one batch to verify separately. All other batches stay
together in their original order. Both groups run full CI. The hint comes
from agreement across diagnostics, a root coverage failure when only one
batch changed script sources, or a complete Knip report of unused files,
value exports, exported types or package subpaths when one batch alone
changed every named file. When the root scripts runner reports one complete
Vitest exception, the worker can suggest the only batch that touched a file
in its trace.
To retry a failed test as transient, the worker needs a matching error after
the last test name in each failure block. Earlier output and messages about retries in progress
do not qualify.

If one package's `test:ci` fails in Vitest or Cargo and another batch changed
shared inputs, the worker can suggest the only batch that touched the failing
workspace. For `test:ci:<group>`, it requires a complete Vitest report with
each failed test inside that workspace. A stack frame from the enclosing
package's `scripts/` directory is allowed for a grouped test only if no other
batch changed that package. The worker leaves the cause open until the two
groups run.

If the installer fails before `train-gates` can run, all failed steps including
`train-gates` must report the same frozen lockfile error. The worker can then
suggest the only batch that changed Bun manifests, configuration, patches,
the lockfile or the install script. If exactly two batches changed these inputs and halving
would keep them together, the worker suggests testing the later batch
separately. A hint never rejects a batch. The worker and Hub
negotiate support on the claim request. Older versions and missing or
ambiguous evidence use ordinary bisection.

Further splits always halve the batch count. With exactly three batches,
Hub normally tests the first alone and the last two together. If the worker
names one of the last two, Hub tests that batch alone and keeps the other
two together in their original order. Both groups still run full CI.

| CI result                                          | What happens                                                                  |
| -------------------------------------------------- | ----------------------------------------------------------------------------- |
| Passed                                             | Members land in order.                                                        |
| Main moved                                         | The train assembles again on the new main.                                    |
| `train-gates` named a PR                           | That batch becomes `needs-action`. The rest assemble again as the same train. |
| Woodpecker could not recreate its workspace claim  | Retry the group within the existing infrastructure retry budget.              |
| Woodpecker confirms a single checkout OOM          | Stop remaining work on that run and retry the group after main recovers.      |
| Failed with a valid split hint                     | Verify the remaining group and the suggested batch separately.                |
| Failed another way, two or more batches            | The train splits in half and each half verifies on its own.                   |
| Failed another way, one batch                      | The batch becomes `needs-action`.                                             |
| Ended before any workflow failed, or only timeouts | The train assembles again, a limited number of times.                         |

A red main blocks ordinary landings. A train that fails normally waits for
main to recover before Merge isolates a failure. If the train's base is
still current and all main verification checks passed on both the current
push and the last failed push, Merge can diagnose a completed Verify failure
while publication is red. The failed publication must also be present on
the current push. The only train failure can be the Verify command and
its downstream status report. Recovery retains priority, and every split
and repair still runs full CI.

When verification names a likely cause, the owning agent can start investigating
while the two groups run. The five-minute owner sync requests `repairHints=true`
on the internal batch list. For ten minutes after a split, Hub can return the
identifiers of one ordinary PR whose head matches both the failed train and
its active child. It sends no log text. The owner checks the evidence on the
original machine and can prepare a local fix. This message neither changes the
queue nor replaces the separate notice if CI confirms a failure.

An agent restart can leave a default workspace claim behind. A retry requires
Woodpecker's exact claim collision error and no separate step or pipeline failure.
Canceled siblings alone do not qualify. Infrastructure interruptions share two
retries before normal failure handling resumes. Each retry requires fresh CI.

For an ordinary train, a checkout memory failure requires exit 137 on the
`clone` step, a matching container UUID in Woodpecker's OOM report and no
independent failures. Merge rechecks the run before requesting cancellation.
It keeps the branch while main is red or CI is still running. Once the failed
run is terminal and main is clear, it can use the same infrastructure retry
budget. A memory failure inside a build or test follows normal failure handling.

The transitions are in [`train-scheduler.ts`](src/domain/train-scheduler.ts), and the
worker's decisions are in toolkit's `src/lib/merge`. The wiki explains
[why verification runs on the train](../docs/wiki/src/content/docs/explanation/ci-pipeline-shape.md)
and [how to operate it](../docs/wiki/src/content/docs/how-to/operate-merge-train-first.md).

## Worker and recovery

The worker uses `POST /api/merge/internal/v1/claim` and `/result`. The
database transaction commits before a claim reaches the worker. A unique
index permits one owner of main across all Hub replicas. The lease lasts 180
seconds. The worker prepares read-only, revalidates the frozen evidence
before dispatch and reconciles from GitHub after an accepted or uncertain
write. A claim replay grants no work. Result receipts must match the claimed
attempt and revision.

An expired dispatch or a lost response holds main. Inspect the batch's
frozen PRs, base, tree and provider request ID. Restore the worker's ability
to read GitHub and let reconciliation verify every commit on main. A known
request can also be released on an authoritative failure with all frozen
members still open. Without a request ID, open PRs alone cannot rule out a
pending GitHub write. Keep the fence in place and escalate to the repository
administrator if GitHub cannot prove the outcome. Never replay the write,
delete a reservation or force a retry to resolve uncertainty.

Confirmed landing releases main and wakes waiters. A separate read-only
check tracks publication for the exact landed tip. The status moves from
`landed` to `merged` when this check finishes. Failed, missing, superseded
or ambiguous publication remains actionable. These outcomes cannot trigger
another GitHub merge.

### Recover a Merge Train landing

A Merge Train lands its batches one by one and holds main until it knows what
GitHub did with each. Hub keeps a durable record in `merge_train_landings`. The
worker posts to `/internal/v1/train/progress` before it asks GitHub to merge a
batch, and again when GitHub returns the request ID. If Hub does not store the
first post, the worker sends nothing to GitHub. A post is refused once its land
claim has been replaced, so a late worker cannot merge anything.

After a lost landing, each batch follows from that record:

| Record                                             | Result                                           |
| -------------------------------------------------- | ------------------------------------------------ |
| Never dispatched                                   | Returns to the queue                             |
| Request ID known, GitHub reports success           | Landed, after the exact commit and tree match    |
| Request ID known, GitHub reports failure           | Needs action                                     |
| Request ID known, GitHub is still working          | Main stays held; checked again                   |
| No request ID, or a receipt that cannot be read    | Main stays held until the PR merges or is closed |
| No landing record (older worker or Hub claimed it) | Same as no request ID                            |

Held main shows as train state `unknown`. It clears by itself when the batch's
PRs turn up merged as expected. If that does not happen, close the PR (the top
one of a stack) to release main, then reopen and resubmit it.

Merging a PR in a GitHub native stack also merges every open PR below it. So
before each request the worker checks that those PRs are exactly the verified
batch, at the same heads, on main. If they are not, nothing is sent and the
batch needs action. The same applies to a batch of several PRs that is no longer
a stack. If the stack cannot be read, or GitHub has not yet moved the next PR
onto main, the worker looks up to three times, two seconds apart. After that it
sends nothing. The train waits if none of it has landed, and otherwise the rest
returns to the queue.

GitHub sometimes refuses a green PR with "required status checks are expected".
The worker retries that batch at most twice, and only while both required
checks are green on the exact head, the PR is still open there and main has not
moved. If the PR is in a GitHub native stack, the retry leaves out
`bypass_rules`. The batch's reason lists every try with GitHub's message, the
stack number and whether the bypass was sent.

The worker starts no request later than 140 seconds into its 180-second budget.
At about six seconds per batch, that is roughly 22 batches. The rest return to
the queue. A train that lands nothing ends as `failed`.

## Interpreting elapsed time

Queue time covers the initial wait and ready-to-dispatch time. Verification
includes pending checks. Landing spans dispatch through readback. Main proof
time runs separately after landing. These are Hub observation times.
Woodpecker's reported CI duration can overlap any of them and can start
before submission. Never add it to the intervals. Missing evidence remains
null. For a service deployment, correlate the exact tip with Delivery via
`toolkit merge timing MB-123 --service SERVICE`.

## Bootstrap and local checks

Hub mounts the server when both `MERGE_DATABASE_URL` and `MERGE_WORKER_TOKEN`
are provisioned. Run `bun run migrate:merge` in the Hub workspace before
serving requests. The module checks its own database at `/readyz/merge`.
Hub authenticates operator reads and writes through its trusted ingress and
checks the origin of writes. The worker credential grants no operator access.
Each configured automation receives a distinct bearer credential for
`POST /api/merge/internal/v1/submit` only. Hub derives the producer from the
credential and accepts one routine PR. The worker verifies provider identity,
branch and head before landing. A definitive producer scope mismatch before
any write cancels the submission and releases the PR. An uncertain write
can never be cancelled this way.

Run `bun run test` here for scheduler and console tests. In
[`alert-dashboard`](../alert-dashboard/README.md), run
`bun run test:extended` for disposable PostgreSQL integration
tests and `bun run test:e2e e2e/merge.spec.ts` for the browser fixture.
