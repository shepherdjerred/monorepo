---
title: Temporal workflow inventory
description: Every workflow in the Temporal fleet, with its trigger, decision maker, and output.
sidebar:
  order: 1
---

Every workflow the Temporal worker runs — scheduled, event-driven,
operator-started, or spawned as a child.

**Brain** is what makes the decisions: **deterministic** code, an **LLM** call,
or a native **agent SDK** run with tools.

Cron times are `America/Los_Angeles` wall-clock. Source:
[`src/workflows/`](https://github.com/shepherdjerred/monorepo/tree/main/packages/temporal/src/workflows).

## Task queue routing

| Concern                    | Queue                     | Poller                          |
| -------------------------- | ------------------------- | ------------------------------- |
| Central Workflow tasks     | `monorepo-workflows`      | credentialless `workflows` role |
| Effects                    | owning domain queue       | Activity-only domain role       |
| Scout stage Workflow tasks | `scout-beta`/`scout-prod` | stage Workflow Deployment       |

Schedules, programmatic roots, and child Workflows name
`monorepo-workflows`. Continue-as-new inherits the current Workflow queue.
Every Activity proxy explicitly names one of the domain queues and the source
guard rejects missing queues or effects routed to `monorepo-workflows`.

## Worker Deployment contract

The central Workflow role has two credentialless Kubernetes Deployments:

| Track     | Image pin                                            | Temporal identity                        |
| --------- | ---------------------------------------------------- | ---------------------------------------- |
| stable    | `shepherdjerred/temporal-worker/workflows/stable`    | `monorepo-central-workflows.<image SHA>` |
| candidate | `shepherdjerred/temporal-worker/workflows/candidate` | `monorepo-central-workflows.<image SHA>` |

Both tracks poll the same Workflow queues, use the exact image Git SHA as the
Build ID, and declare `AUTO_UPGRADE` as the default Workflow behavior. Activity
Workers remain unversioned because Workflow code, not effect execution, is the
determinism boundary.

| Target       | Workflow queue       | Worker Deployment            | Image pin prefix                               |
| ------------ | -------------------- | ---------------------------- | ---------------------------------------------- |
| `central`    | `monorepo-workflows` | `monorepo-central-workflows` | `shepherdjerred/temporal-worker/workflows/`    |
| `scout-beta` | `scout-beta`         | `scout-beta-workflows`       | `shepherdjerred/scout-for-lol/beta/workflows/` |
| `scout-prod` | `scout-prod`         | `scout-prod-workflows`       | `shepherdjerred/scout-for-lol/prod/workflows/` |

Scout beta requires two workflow-capable image releases. Pins at or before build
12197 create no workflow-only pods. Copying the first capable candidate pin to
stable creates only the stable pod; a later distinct candidate pin creates the
ramp target. Both pods have only Temporal and DNS egress, expose SDK metrics to
Prometheus, and carry no Discord, PostgreSQL, Riot, S3, or report-lake access.
The embedded backend poller completes histories created before Workflow
Deployment routing, but is not a rollback version. Scout production repeats
the sequence only after beta acceptance. A rollback restores a build production
already accepted, so that earlier acceptance replaces the beta check
([`worker-deployment-target.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/lib/worker-deployment-target.ts)).

Bootstrap configuration:

| Name                              | Contract                                   |
| --------------------------------- | ------------------------------------------ |
| `TEMPORAL_NAMESPACE`              | required `dev`, `beta`, or `prod`          |
| `TEMPORAL_WORKER_DEPLOYMENT_NAME` | paired with Build ID; central value above  |
| `TEMPORAL_WORKER_BUILD_ID`        | exact lowercase 40-character image Git SHA |

The image bakes `GIT_SHA` as build provenance. When Kubernetes supplies a
deployment name, the worker resolves a missing explicit Build ID from that
immutable SHA. Non-image runtimes can set `TEMPORAL_WORKER_BUILD_ID` directly.
A partial or non-SHA identity fails before the Workflow Worker starts.

Use `toolkit deploy workers list ENVIRONMENT --json` to inspect retained hosts,
and `toolkit deploy start ENVIRONMENT VERSION_SET --json` to request a release.
Delivery freezes host and artifact identities in PostgreSQL, then verifies
replay, canaries, native routing and observation windows before acceptance.
Use `temporal/prod`, `scout-for-lol/beta`, or `scout-for-lol/prod` explicitly.
Independent worker recovery and retirement use the same toolkit command family.
Native diagnostics remain available through `toolkit temporal` and Prometheus.

## Repo upkeep

| Workflow            | Trigger     | Brain                            | Output                                                                      |
| ------------------- | ----------- | -------------------------------- | --------------------------------------------------------------------------- |
| fetcher             | daily 05:00 | deterministic                    | S3 overwrite                                                                |
| deps-summary        | Mon 08:00   | deterministic + optional summary | heartbeat email                                                             |
| llm-catalog-refresh | Mon 09:00   | deterministic                    | PR or [durable alert](/explanation/temporal/workflow-families/#repo-upkeep) |
| homelab-crd-imports | daily 05:30 | deterministic                    | PR                                                                          |
| pokeemerald-data    | daily 04:30 | deterministic                    | PR                                                                          |
| protobufjs v8 watch | Mon 09:00   | deterministic                    | heartbeat email                                                             |

Ordinary LLM summaries use the shared direct-provider runtime. The
deterministic `llm-catalog-refresh` sync compares the reviewable repository
catalog with models.dev and LiteLLM. It
fails when a current ordinary-inference route disappears instead of silently
changing model identity.

## Scout

Schedule defaults: [Scout schedule definitions](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/schedules/scout-schedule-definitions.ts).

| Workflow                   | Trigger                                          | Brain                  | Output                          |
| -------------------------- | ------------------------------------------------ | ---------------------- | ------------------------------- |
| data-dragon version check  | 06:00 Sun–Fri                                    | deterministic          | heartbeat + **auto-merge PR**   |
| data-dragon weekly refresh | Sat 06:00                                        | deterministic          | heartbeat + **auto-merge PR**   |
| season-refresh             | Mon 07:00                                        | agent research + gates | heartbeat + PR                  |
| showcase-refresh           | Mon 10:00                                        | deterministic          | PR                              |
| queue-windows              | daily 06:45                                      | deterministic + LLM    | heartbeat + gated PR            |
| image-gc                   | daily 04:00                                      | deterministic          | S3 deletions                    |
| competition updates        | every minute                                     | deterministic          | due Discord standings           |
| clash snapshot             | every 15 minutes                                 | deterministic          | Clash-v1 schedule and roster    |
| notification intent expiry | every 5 minutes                                  | deterministic          | overdue intents to `expired`    |
| progression reconciliation | every minute, initially active                   | deterministic          | resume interrupted starts       |
| pipeline reconciliation    | every minute; beta active, prod initially paused | deterministic          | re-drive stalled pipeline work  |
| prematch discovery         | every 30 seconds                                 | deterministic          | one game Workflow per live game |
| post-match discovery       | every minute                                     | deterministic          | serialized match Workflows      |
| initial history            | reconciliation                                   | deterministic          | paged S3/lake ingestion         |
| Explore ranked history     | on-demand Explore tool                           | deterministic          | 100 ranked games + lake fold    |
| Explore match timelines    | on-demand Explore tool                           | deterministic          | up to 10 timelines + lake fold  |
| report Schedule reconcile  | Signal + every minute                            | deterministic          | per-report Schedules            |
| report run                 | report Schedule or manual request                | deterministic          | persisted and Discord output    |
| Explore turn               | one user turn                                    | LLM with durable guard | persisted answer and SSE        |
| report-AI edit             | one user edit                                    | LLM with durable guard | persisted report revision       |
| queue canary               | operator before/after rollout                    | deterministic          | four queue-routing results      |

## Discord archive

One daily schedule per guild profile, `discord-archive-daily-<key>`. Every
workflow takes `{ guild: <key> }`; operator actions run through
`discord-archive:operate --guild=<key>`. A profile with `captureStructure`
also records the guild, roles, channels, emojis, stickers and members in each
snapshot before it reads any channel. The `tsmc` schedule registers paused
until its first snapshot is approved.

| Workflow                  | Trigger                                  | Brain         | Output               |
| ------------------------- | ---------------------------------------- | ------------- | -------------------- |
| archive capture           | daily 04:15 `glitter-boys`, 05:15 `tsmc` | deterministic | immutable S3 archive |
| archive inventory         | operator (`discord-archive:operate`)     | deterministic | channel-scope object |
| archive backfill          | operator (`discord-archive:operate`)     | deterministic | immutable S3 archive |
| channel backfill (canary) | operator (`discord-archive:operate`)     | deterministic | immutable S3 archive |
| channel overlap           | child of daily capture                   | deterministic | drift re-backfill    |

## Glitter

| Workflow            | Trigger                      | Brain             | Output       |
| ------------------- | ---------------------------- | ----------------- | ------------ |
| context-refresh     | Mon 11:00                    | LLM (cost-capped) | PR           |
| context cache audit | operator (`glitter:operate`) | deterministic     | cache report |

Only archive capture and context-refresh are scheduled.

## Homelab maintenance

| Workflow                                                                                                                            | Trigger                                | Brain         | Output                                                  |
| ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------- | ------------------------------------------------------- |
| zfs-maintenance                                                                                                                     | Sun 03:00                              | deterministic | scrub + autotrim                                        |
| the-storm-rwf-recording-archive                                                                                                     | hourly (flag-gated)                    | deterministic | rwf recordings in object storage + `.archived` markers  |
| ci-uv-cache-prune-weekly                                                                                                            | Sun 03:15                              | deterministic | uv cache prune                                          |
| velero-orphan-audit                                                                                                                 | daily 03:30                            | deterministic | metrics only                                            |
| container-fault-watch                                                                                                               | every 5 min (starts paused)            | deterministic | Errors events for dead or stuck first-party containers  |
| seaweedfs-lifecycle-enforcer                                                                                                        | daily 04:30 (paused)                   | deterministic | S3 lifecycle expiry candidates (deletes behind a flag)  |
| delivery-artifact-retention                                                                                                         | daily 05:15 (paused)                   | deterministic | unreferenced Delivery archives (deletes behind a flag)  |
| kometa-daily                                                                                                                        | daily 04:30                            | deterministic | Plex metadata sync                                      |
| [feeds-refresh](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/schedules/schedule-definitions-early.ts) | hourly at `:13` and `:43` (flag-gated) | deterministic | upstream RSS/Atom feed poll                             |
| ci-bun-cache-gc                                                                                                                     | every 5 min                            | deterministic | Bun cache GC                                            |
| ci-trivy-db-refresh                                                                                                                 | every 6 hours                          | deterministic | Trivy database refresh                                  |
| ci-workspace-reaper                                                                                                                 | every 15 min (paused)                  | deterministic | leaked CI pods and workspace claims deleted             |
| ci-extended-verify-nightly                                                                                                          | daily 02:00                            | deterministic | fails on red; each red streak gets one Tracker AI issue |
| dns-audit                                                                                                                           | daily 06:00                            | deterministic | logs                                                    |
| pq-key-exchange-probe                                                                                                               | every 15 min                           | deterministic | `pq_probe_*` metrics + Prometheus alerts                |
| temporal-failure-watch                                                                                                              | every 5 min                            | deterministic | durable alert occurrence                                |
| temporal-schedule-reruns                                                                                                            | every 10 min (paused)                  | deterministic | bounded reruns of opted-in schedules (flag-gated)       |
| report-freshness-monitor                                                                                                            | every 15 min                           | deterministic | metrics + durable alert                                 |
| TaskNotes canary                                                                                                                    | Mon 09:00                              | deterministic | heartbeat email                                         |
| main-vuln-scan                                                                                                                      | Sun 05:00                              | deterministic | report email + durable alert on CRITICAL                |

## Home automation

| Workflow                 | Trigger                           | Brain         | Output                                               |
| ------------------------ | --------------------------------- | ------------- | ---------------------------------------------------- |
| good-morning ×3          | 07:00, 08:00, 08:15 every day     | deterministic | floor heat, music, scenes                            |
| apply-climate-schedule   | 00:00, 07:00, 08:00               | deterministic | bedroom and living-room heat                         |
| vacuum-if-not-home       | 08/11/16:00                       | deterministic | vacuum fleet                                         |
| welcome-home             | arrival edge                      | deterministic | scenes, lights, dock                                 |
| leaving-home             | last-departure edge               | deterministic | lights off, vacuums                                  |
| reconcile-lock           | every presence edge               | deterministic | deadbolt (settled)                                   |
| reconcile-climate        | every presence edge               | deterministic | bedroom and living-room heat, after 90 s             |
| reconcile-christmas-tree | presence edge or tree `on -> off` | deterministic | Christmas tree shuffled Hue scenes while home (flag) |
| pet-care-alerts          | HA sensor state changes           | deterministic | HA, iPhone, Alertmanager                             |
| good-night               | iOS shortcut                      | deterministic | scene + sleep audio                                  |
| sleep-music              | iOS Shortcut + duration           | deterministic | bedroom sleep audio                                  |
| sleep-ac                 | iOS Shortcut + duration           | deterministic | bedroom cooling                                      |

Parameters for the sleep and morning routines are in
[Home automation routines](/reference/home-automation-routines/).

## GitHub PRs

| Workflow                      | Trigger                        | Brain         | Output                                   |
| ----------------------------- | ------------------------------ | ------------- | ---------------------------------------- |
| merge-conflict check          | PR push / main push            | deterministic | required status                          |
| pr-code-review                | PR open / sync / ready         | deterministic | required `ci/code-review` status         |
| code-review-coordinator       | signalWithStart from PR review | deterministic | weighted provider assignment + cooldowns |
| backfill-open-pr-code-reviews | operator                       | deterministic | per-PR review workflows                  |
| ci-pipeline-cancel            | PR close                       | deterministic | cancelled builds                         |

## Agent tasks

| Workflow                 | Trigger               | Brain                             | Output          |
| ------------------------ | --------------------- | --------------------------------- | --------------- |
| agent-task               | doc block / CLI / API | **agent** investigation           | heartbeat email |
| homelab-audit-daily      | daily 05:30           | collectors + optional LLM summary | heartbeat email |
| homelab-audit (operator) | operator CLI          | same deterministic implementation | heartbeat email |

All heartbeat emails use one validated report envelope. A clear status requires
successful evidence for every required check; partial and failed runs still
send. Models cannot select the status or subject.

## Durable agent chats

| Workflow                  | Trigger                    | Brain                           | Output                           |
| ------------------------- | -------------------------- | ------------------------------- | -------------------------------- |
| agent-chat                | ingress or schedule update | Claude Code or Codex App Server | cataloged resumable turn         |
| agent-chat-turn-receipt   | shared chat client         | deterministic                   | retained run-pinned turn outcome |
| agent-chat-catalog        | client update              | deterministic                   | chat metadata + active bindings  |
| scheduled-agent-chat-turn | declared Temporal Schedule | deterministic dispatcher        | update to a cataloged chat       |
| HTTP agent chat           | HTTP POST                  | deterministic dispatcher        | durable pollable turn result     |
| Discord agent chat        | Discord slash command      | deterministic dispatcher        | durable channel delivery         |

Agent chat Activities run on `agent-task`. Scheduled dispatch waits on its own
`agent-chat-dispatch` queue inside the repo worker process, so it occupies
neither the provider queue nor unrelated `repo-automation`. HTTP and Discord
command Activities run on `agent-chat-ingress`; Discord sends use the isolated
`agent-chat-delivery` queue so long command waits cannot consume their slots.
Only the control worker accepts the dedicated bot token used by delivery.
Provider session slices are stored in SeaweedFS; the workspace is fresh for
each turn.
Receipt dispatch uses a separate `agent-chat-receipts` queue in the repo process,
so a scheduled dispatcher waiting for a receipt cannot occupy its executor.
Every global Activity queue has a schedule-to-close admission bound in addition
to its execution timeout. Scheduled turns carry the occurrence's provider-start
deadline through the receipt and chat update; both the chat Workflow and the
provider Activity reject an expired turn before creating a workspace or invoking
Claude Code or Codex. This prevents a backed-up global queue from applying a
scheduled turn after its originating Workflow has timed out.

Source: [receipt dispatch contract](/reference/durable-agent-chat-storage/#turn-receipts).

## Related

- [Schedule reference](/reference/temporal-schedules/) — cron mechanics
- [Roll out Scout's Temporal workers](/how-to/roll-out-scout-temporal/) — cutover and acceptance procedure
- [Agent task input](/reference/agent-task-input/) — the task schema
- [Durable agent chats](/explanation/temporal/durable-agent-chats/) — chat identity and persistence boundaries
- [Why Temporal](/explanation/temporal/overview/) — what the fleet is for
