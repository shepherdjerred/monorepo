---
title: Temporal schedule mechanics
description: How cron and interval schedules are defined, reconciled, paused, deleted, and caught up after an outage.
sidebar:
  order: 2
---

All recurring automation is a single `SCHEDULES` array in
[`schedule-definitions.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/schedules/schedule-definitions.ts).
Every worker boot upserts the whole fleet.

[`register-schedules.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/schedules/register-schedules.ts)
owns reconciliation and the explicit `DELETED_SCHEDULE_IDS` allowlist.

For the list of what runs and when, see
[Temporal workflow inventory](/reference/temporal-workflows/).

## Schedule properties

| Property        | Value                                                                |
| --------------- | -------------------------------------------------------------------- |
| Timing          | Cron with an IANA timezone, or a fixed interval with optional offset |
| Timezone        | Declared per cron schedule; interval schedules do not use a timezone |
| Overlap policy  | `SKIP` by default; reports use `BUFFER_ONE`                          |
| Reconciliation  | upsert of every schedule at each worker boot                         |
| Source of truth | the `SCHEDULES` array in code; a PR is the change process            |
| Deletion        | explicit — add the schedule ID to the deletion list                  |
| Orphan drift    | a metric is exported for any server schedule code no longer defines  |

## Pause behaviour

| Situation                                                  | Result                                                         |
| ---------------------------------------------------------- | -------------------------------------------------------------- |
| Paused in the Temporal UI                                  | preserved across restarts and reconciliation                   |
| Required environment variable missing                      | auto-paused at boot, with a note                               |
| New declared beta Scout fixed Schedule                     | active; production retains its declaration's activation policy |
| Beta Scout pause exactly matching a retired migration note | cleared during reconciliation; other pauses preserved          |
| Removed from `SCHEDULES`                                   | remains on the server until added to the deletion list         |

The beta exception applies only to declared Scout fixed Schedules in
[`scout-schedule-definitions.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/schedules/scout-schedule-definitions.ts).
The exact retired notes are:

- `Paused until the matching Scout Temporal feature family is enabled and legacy work is drained`
- `Paused until the matching Scout Temporal feature family is enabled`

[`schedule-state.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/schedules/schedule-state.ts)
checks missing credentials before this exception. Manual pauses, including an
empty note, and credential pauses remain preserved. Reconciliation does not
backfill missed executions.

## Catchup windows

| Schedule class                       | Catchup window |
| ------------------------------------ | -------------- |
| Most schedules and Scout maintenance | 1 hour         |
| Time-of-day home automation          | 5 minutes      |
| Scout latest-state polling           | 5 minutes      |
| Scout user reports                   | 1 hour         |

Scout's fixed schedules live in the central array. Enabled product reports are
the deliberate exception: each report owns a dynamic
`scout-<stage>-report-<reportId>` Schedule, identified by an exact ownership
memo. Postgres owns the cron, timezone, enabled state, and revision. The report
outbox reconciler owns creation, closed-world updates, and tombstone deletion.
Central orphan detection exempts only an ID whose strict memo matches that ID;
lookalike or mismatched schedules still alert and are never deleted
automatically.

Home automation is deliberately tight: an 08:00 vacuum run should not fire at
noon after an outage.

## Automation classes

| Class                   | Touches                   | Review boundary         |
| ----------------------- | ------------------------- | ----------------------- |
| Repo-artifact jobs      | a committed artifact      | a PR                    |
| Live-maintenance jobs   | running systems, in place | none — trusted directly |
| Report-only agent tasks | nothing; emails findings  | none — cannot write     |

Repo-artifact jobs open a PR on drift under a GitHub App token. Most await
review; the additive-only lanes (Scout's Data Dragon refresh, queue-windows)
use `gh pr merge --auto` and land on green checks.

One repo-artifact job is not deterministic: `scout-season-refresh` runs the
Claude Agent SDK to derive season changes.

The four CI-cache and Kometa maintenance activities run on the serial
`maintenance` task queue in one persistent worker; they do not create Kubernetes
Jobs.

## Related

- [How to pause or debug a schedule](/how-to/pause-or-debug-a-schedule/)
- [Temporal report emails](/reference/temporal-report-emails/)
- [Why Temporal](/explanation/temporal/overview/)
