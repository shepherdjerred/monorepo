---
title: The Tracker agent queue
description: Why agent dispatch moved to the Kubernetes control plane, how provider and worker routing work, and which isolation boundaries were dropped.
sidebar:
  order: 5
---

Tracker agent dispatch separates durable orchestration in Kubernetes from
interactive execution on workstation hosts. `packages/agents` owns assignment
state, provider scoring, and worker scheduling, while personal machines run
each coding session inside Herdr.

Explicit dispatch from Tracker replaces local polling daemons, label-based
state machines, and single-host Docker wrappers.

```mermaid
flowchart LR
  accTitle: Tracker agent dispatch architecture
  accDescr: Tracker UI and toolkit CLI enqueue assignments into packages/agents. A 2-minute Temporal schedule triggers dispatch ticks that read LLM Gateway quotas, worker vitals, and Forum leases, then invoke HerdrExecutionRuntime over the agents-dispatcher Tailscale sidecar to start or message sessions on Karpathy, MacBook, and Windows.

  UI[Tracker UI & toolkit CLI]
  CTRL[packages/agents\ncontrol plane & PostgreSQL]
  TICK[Temporal schedule\nagents-dispatch-tick 2m]
  QUOTA[LLM Gateway quotas\n& Forum leases]
  RT[ExecutionRuntime\nHerdrExecutionRuntime]
  WORKERS[Workstation workers\nKarpathy, MacBook, Windows]

  UI -->|enqueue / cancel / guidance| CTRL
  TICK -->|tick| CTRL
  QUOTA --> CTRL
  CTRL --> RT
  RT -->|SSH via tag:agents-dispatcher| WORKERS
```

## Why the control plane lives in Kubernetes behind `ExecutionRuntime`

Running orchestration inside
[`packages/agents`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/domain/dispatch/dispatcher.ts)
keeps queue assignments alongside the agent registry, machine vitals, and LLM
Gateway quota telemetry in one PostgreSQL-backed service. A sleeping laptop no
longer stalls queue visibility or loses assignment state.

Recurring reconciliation runs through the 2-minute Temporal interval schedule
[`agents-dispatch-tick`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/schedules/maintenance/agents-dispatch.ts)
with `SKIP` overlap protection. That avoids host `launchd` plists and
in-process timers while keeping tick execution observable in Temporal.

The controller talks to workers only through the
[`ExecutionRuntime`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/domain/execution-runtime.ts)
interface (`probeWorkers`, `startRun`, `deliverGuidance`, and optional
`takeOver`). Today
[`HerdrExecutionRuntime`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/infrastructure/runtime/herdr-runtime.ts)
implements that contract over `hc` and SSH. Swapping in a Temporal durable-agent
runtime later requires a new runtime adapter, not a rewrite of Tracker UI,
provider ranking, or lock-aware scheduling.

## Explicit dispatch replaces Tracker label abuse

Tracker issues are queued explicitly from the Issue Detail **Agent** section
([`issue-agent-section.tsx`](https://github.com/shepherdjerred/monorepo/blob/main/packages/tracker/src/client/dispatch/issue-agent-section.tsx)),
the issue list context menu, or `toolkit agent dispatch`. Automatic backlog
intake stays off by default (`AGENTS_DISPATCHER_AUTO_INTAKE_ENABLED=false`) in
[`config.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/server/config.ts).

Earlier automation overloaded issue labels (`agent:autonomous`, `agent:queued`,
`agent:codex`, and `agent:blocked`) as a makeshift job queue. Labels are a poor
control plane: they mix taxonomy with transient execution state, require manual
cleanup after failures, and cannot hold provider, worker, branch, or PR
metadata. First-class assignment records in `packages/agents` keep human-in-the-loop
dispatch clear and keep Tracker's label catalog focused on issue triage.

## Human and machine sessions share one fleet

Every dispatched Herdr session is tagged `agent.initiator=machine` when
[`buildWorktreeRequest`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/infrastructure/runtime/herdr-start-codec.ts)
creates its worktree, while interactive sessions default to
`agent.initiator=human`.

Using one shared registry with an explicit initiator field avoids splitting
observability across two tools. Herdr's tab bar and Hub's `/agents` fleet view
([`fleet-page.tsx`](https://github.com/shepherdjerred/monorepo/blob/main/packages/alert-dashboard/src/modules/agents/fleet-page.tsx))
both filter cleanly on `All | Human | Machine`. Machine sessions also contribute
separate CPU headroom in worker load calculations, and taking over a session
relabels it to `human` without restarting the terminal.

## Five-provider routing balances capability and quota

When an issue is dispatched with `Auto` provider selection,
[`rankProviders`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/domain/dispatch/provider-ranking.ts)
scores every non-exhausted provider across `claude-code`, `codex`,
`antigravity`, `grok`, and `muse`:

```text
score = remainingPct × tierWeight × resetUrgencyMultiplier
```

- **Task tiers:** [`classifyTaskTier`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/domain/dispatch/provider-ranking.ts)
  buckets issues into `complex_design`, `standard`, or `straightforward` from
  effort, kind, labels, and keywords. Design and large refactors weight Claude
  highest; routine engineering favors Codex and Antigravity; docs and chores
  drain Grok and Muse before spending scarce frontier quota.
- **Reset urgency:** [`computeResetUrgencyMultiplier`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/domain/dispatch/provider-ranking.ts)
  boosts providers with unused quota close to a reset window (up to `1.5×`) and
  throttles low-remaining providers far from reset (down to `0.85×`).
- **Exhaustion guard:** Providers marked exhausted, at `0%` remaining, at `>= 90%`
  five-hour usage, or at `>= 100%` weekly usage are excluded before scoring.
  Antigravity counts only its Gemini pool, because its third-party pool can run
  out while Gemini runs still work. A provider with no reading for its pool is
  unknown and stays eligible.

An incident commander set to `auto` uses the same ranking through
[`recommendProvider`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/domain/dispatch/recommend-provider.ts),
with one difference: only providers with a usage reading count. When usage
can't be read, or every provider is out of quota, the launcher uses its fixed
default and says so on the incident timeline.

## Worker scheduling spreads load and respects shared locks

[`selectWorker`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/domain/dispatch/worker-scheduler.ts)
chooses among Karpathy, MacBook, and Windows hosts in three stages:

1. **Eligibility:** Rejects offline workers, platform mismatches inferred from
   issue labels (such as `darwin` for Apple tasks or `win32` for Windows tasks),
   saturated hosts (`>= 85%` CPU or `>= 90%` RAM), and lock conflicts
   ([`reconcile.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/domain/dispatch/reconcile.ts)).
2. **Effective load:** [`computeWorkerLoad`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/domain/dispatch/worker-load.ts)
   combines live CPU with a four-minute warmup penalty per recent dispatch,
   per-machine-agent headroom, weighted memory usage, and a battery penalty for
   unplugged laptops.
3. **Banded round-robin:** Eligible workers within 15 load points of the
   quietest host are ordered by oldest `lastDispatchedAt`, spreading bursts
   across idle hosts rather than stacking work onto one workstation.

Each worker's own reporter measures its load. On macOS, memory use comes from the
kernel's availability level rather than free pages, because macOS fills spare RAM
with cache it can reclaim at once and would otherwise look saturated. Worker
summaries also carry the kernel's memory pressure and when the vitals were
sampled. Both are for readers: neither changes eligibility.

Lock checks merge explicit locks on active assignments with open Tracker Forum
`notice` leases parsed by
[`tracker-forum-leases.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/infrastructure/dispatch/tracker-forum-leases.ts).
Two runs that need the same simulator, browser, or local service cannot collide
on one host.

## Tracker comments keep the main loop out of terminals

Autonomous work should not force context-switching into SSH or multiplexer tabs
for routine questions. Posting in the **Agent** reply box or adding a normal
Tracker comment triggers
[`Collaboration.comment`](https://github.com/shepherdjerred/monorepo/blob/main/packages/tracker/src/infrastructure/collaboration.ts),
which forwards human replies to
[`deliverGuidance`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/domain/dispatch/dispatcher.ts)
and delivers them into the live session via `hc send`.

Decisions stay attached to the issue audit trail. Only when interactive
debugging is faster does the operator select **Take over in Herdr**, converting
the session to `agent.initiator=human` as an escape hatch.

## Why the Docker sandbox, custom GitHub App, and leak scanner were dropped

The retired local runner wrapped every coding turn in a Docker container,
authenticated publications through a dedicated GitHub App, and ran a custom host
leak scanner before pushing.

For a single-owner monorepo where coding agents already operate on trusted
workstations, that extra layer created friction without adding a real security
boundary:

- **Host-native toolchains:** macOS Xcode builds, Windows WinUI checks, local
  browser sessions, and Herdr itself cannot run cleanly inside a generic Linux
  container.
- **Duplicate publishing identity:** Pushing from workstation git credentials
  under existing owner-controlled accounts avoids maintaining a bespoke GitHub
  App, private key rotation, and separate CI allowlist rules.
- **Existing repository gates:** Secret scanning (`gitleaks`), Woodpecker CI,
  and human PR review already gate every branch before merge, while Tailscale
  ACLs confine `tag:agents-dispatcher` strictly to SSH ports `22` and `2222` on
  admin workstations
  ([`main.tf.json`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/tofu/tailscale/main.tf.json)).

## Related

- [Run the Tracker agent queue](/how-to/run-the-tracker-agent-queue/)
- [Homelab control-plane access](/reference/homelab-control-plane-access/)
- [The agent task security boundary](/explanation/temporal/agent-task-boundary/)
