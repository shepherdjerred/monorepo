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

In Hub, select a **Board** card to preview its progress. Choose **Details**
to open that batch in **List**. The three indicators track PR checks, the
GitHub merge and main CI separately. Expand a batch to inspect submitted
revisions from base to tip, open the CI run and compare attempt timings.

For a failed check, repair the affected PR and publish the updated stack
before using **Copy retry command**. Confirm the batch ID and attempt with
`toolkit merge status MB-123`. Running the copied command in a terminal
pins the published heads for another full check. `--expected-attempt`
prevents an outdated retry. If the attempt has changed, inspect it again.
Investigate an unconfirmed merge or a main CI failure without retrying.

| Operator endpoint under `/api/merge/v1` | Behavior                                                                                                                                    |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /`                                | Reserve one PR or a declared stack of 2–15 PRs.                                                                                             |
| `GET /?needsAction=true`                | List actionable batches. Omit the filter for the queue and recent completions. Responses include up to 200 records and indicate truncation. |
| `GET /:id`                              | Read the latest attempt, queue position, frozen revisions and evidence.                                                                     |
| `GET /:id?after=N`                      | Wait up to ten seconds for an actionable attempt newer than N or any terminal status. The client resumes waiting on a nonmatching snapshot. |
| `POST /:id/retry`                       | Restart a blocked attempt with the same ordered PR numbers and optionally refreshed heads.                                                  |
| `POST /:id/cancel`                      | Release the reservation before dispatch.                                                                                                    |
| `GET /:id/timing`                       | Read timing for every attempt, including failures.                                                                                          |

Retry and cancel require `expectedAttempt` and a new request ID. A failed
check keeps the members together for repair but frees the dispatch slot.
Incident priority applies only to one repair PR linked by the current
commander of an open `main-ci` incident. Hub verifies that grant at
submission, preparation and dispatch. Priority leaves the other checks intact.

Automatic grouping is observation only. Merge checks at most ten already
waiting singles without waiting for arrivals. It records distinct groups of
five to ten ready routine PRs with the same base. Candidate counts measure
opportunities. They do not establish compatibility, CI savings or permission
to restack. Executing such groups requires positive Hub Experiment evidence,
provider-enforced fencing and an explicit implementation change.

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
