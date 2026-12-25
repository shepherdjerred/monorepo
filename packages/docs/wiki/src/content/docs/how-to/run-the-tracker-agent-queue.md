---
title: Run the Tracker agent queue
description: Dispatch Tracker issues to Herdr workers, reply to running agents, monitor the queue, and bootstrap the Kubernetes control plane.
sidebar:
  order: 2
---

Dispatch Tracker issues to workstation workers through `packages/agents`,
monitor active runs in Hub or the CLI, and reply directly from Tracker.

Queue state, provider ranking, and worker scheduling run in Kubernetes.
Workstation hosts execute each run inside a Herdr worktree over Tailscale SSH.

## 1. Dispatch an issue

Open an issue in Tracker and locate the **Agent** section in the properties rail
([`issue-agent-section.tsx`](https://github.com/shepherdjerred/monorepo/blob/main/packages/tracker/src/client/dispatch/issue-agent-section.tsx)).

1. Select a **Provider**: `Auto`, `Claude`, `Codex`, `Antigravity`, `Grok`, or
   `Muse` ([`agent-section-parts.tsx`](https://github.com/shepherdjerred/monorepo/blob/main/packages/tracker/src/client/dispatch/agent-section-parts.tsx)).
2. Select a **Worker**: `Auto`, `Karpathy`, `MacBook`, or `Windows`.
3. Choose **Send to Agent**.

To dispatch one or more issues from a list view with `Auto` routing, right-click
the selection and choose **Send to Agent**
([`menu-items.tsx`](https://github.com/shepherdjerred/monorepo/blob/main/packages/tracker/src/client/controls/menu-items.tsx)).

To enqueue from the terminal, run
[`toolkit agent dispatch`](https://github.com/shepherdjerred/monorepo/blob/main/packages/toolkit/src/commands/agent/dispatch.ts):

```bash
toolkit agent dispatch AI-123
toolkit agent dispatch AI-123 --provider claude-code --worker karpathy --lock ios-sim
```

No Tracker labels are required. Dispatch creates a native assignment record in
[`DispatchController.enqueue`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/domain/dispatch/dispatcher.ts).

## 2. Check queue status and cancel runs

Open Hub at `/agents` to inspect the **Workers & Queue** strip
([`dispatch-strip.tsx`](https://github.com/shepherdjerred/monorepo/blob/main/packages/alert-dashboard/src/modules/agents/dispatch-strip.tsx)).
It shows worker reachability, CPU and memory use, active agent counts, held
resource locks, and queued or active assignments.

For CLI inspection, run
[`toolkit agent queue`](https://github.com/shepherdjerred/monorepo/blob/main/packages/toolkit/src/commands/agent/dispatch.ts):

```bash
toolkit agent queue
toolkit agent queue --json
```

In the JSON, each entry in `workers` has `memoryPressure` (`normal`, `warn`,
`critical`, or null when the host cannot report it) and `vitalsObservedAt`, the
time its load was sampled. Treat the load as stale when that time is more than a
few minutes old.

To cancel a queued or active run, select **Cancel** in the issue's **Agent**
section or run:

```bash
toolkit agent cancel AI-123 --reason "re-scoping"
```

Cancelling interrupts the agent's current turn and leaves its Herdr session and
worktree open. If the stop cannot be confirmed, the assignment is still
cancelled and its error says that the session may still be running.

## 3. Reply to an agent or take over in Herdr

When an agent pauses for input, the **Agent** section switches to **Needs
reply** and displays the question summary
([`issue-agent-section.tsx`](https://github.com/shepherdjerred/monorepo/blob/main/packages/tracker/src/client/dispatch/issue-agent-section.tsx)).

1. Answer in the inline **Reply in Tracker** box, or post a standard issue
   comment.
2. Human comments invoke
   [`dispatch.deliverGuidance`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/domain/dispatch/dispatcher.ts)
   best-effort through
   [`Collaboration.comment`](https://github.com/shepherdjerred/monorepo/blob/main/packages/tracker/src/infrastructure/collaboration.ts).
3. [`HerdrExecutionRuntime.deliverGuidance`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/infrastructure/runtime/herdr-runtime.ts)
   delivers the reply into the live session via `hc send` and returns the
   assignment to `running`.

When manual terminal control is faster than commenting, select **Take over in
Herdr** in the **Agent** section. The runtime runs
`hc label <target> agent.initiator=human`
([`herdr-runtime.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/infrastructure/runtime/herdr-runtime.ts))
so the session leaves the machine-dispatched bucket.

Use the `All | Human | Machine` filter in Herdr's tab bar or on Hub `/agents`
([`fleet-page.tsx`](https://github.com/shepherdjerred/monorepo/blob/main/packages/alert-dashboard/src/modules/agents/fleet-page.tsx))
to isolate autonomous sessions from interactive ones.

## 4. Bootstrap the control plane and worker hosts

Run these checks when onboarding a new workstation worker or standing up the
dispatcher in Kubernetes.

1. **Apply Tailscale ACLs:** Verify the OpenTofu policy allows
   `tag:agents-dispatcher` to reach `autogroup:admin:22,2222` and denies
   cluster, server, and delivery ports
   ([`main.tf.json`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/tofu/tailscale/main.tf.json)).
   The `agents` Deployment attaches a userspace Tailscale sidecar with
   `TS_HOSTNAME=agents-dispatcher` and `TAILSCALE_SOCKS5_PROXY=127.0.0.1:1055`
   ([`agents/index.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/cdk8s/src/resources/agents/index.ts)).
2. **Prepare worker SSH daemons:** Apply the dotfiles on macOS workers. The
   `com.jerred.herdr-worker-sshd` LaunchAgent then serves a rootless `sshd` on
   port `2222` of the Mac's tailnet address. Tailscale SSH owns port `22` there
   and refuses the tagged dispatcher. On Windows workers, add the line from
   `packages/dotfiles/private_dot_ssh/private_herdr-worker/private_authorized_keys`
   to `administrators_authorized_keys`; OpenSSH Server stays on port `22`.
   Confirm `hc` and `herdr-new-worktree` are installed on each worker.
3. **Configure `HERDR_RUNTIME_WORKERS`:** Add the worker and its public host key
   to
   `agentWorkers` in
   [`platform-model.json`](https://github.com/shepherdjerred/monorepo/blob/main/packages/homelab/src/platform-model.json).
   A Mac prints its host key with `cat ~/.ssh/herdr-worker/host_ed25519.pub`.
   The dispatcher's private key is the 1Password item
   `Agents Dispatcher Worker SSH`. The JSON must match
   [`RuntimeWorkerConfigSchema`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/domain/execution-runtime.ts),
   parsed by
   [`parseRuntimeWorkersEnv`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/infrastructure/runtime/herdr-runtime.ts)
   and rendered into a SOCKS5-proxied SSH config by
   [`ssh-config.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/infrastructure/runtime/ssh-config.ts).

| Field            | Required | Example / notes                                           |
| ---------------- | -------- | --------------------------------------------------------- |
| `id`             | Yes      | `karpathy`, `macbook`, or `desktop` (SSH `Host` alias)    |
| `machineId`      | No       | Lowercase computer name, when it is not `id`              |
| `host`           | Yes      | Tailnet hostname or IP reachable from `agents-dispatcher` |
| `user`           | Yes      | OS login account running Herdr                            |
| `port`           | No       | Defaults to `22`; set `2222` for macOS workers            |
| `platform`       | Yes      | `linux`, `darwin`, or `win32`                             |
| `repoRoot`       | Yes      | Primary checkout path used to create Herdr worktrees      |
| `worktreesRoot`  | No       | Override for the worktree parent directory                |
| `identityFile`   | No       | Mounted SSH private key path (`IdentitiesOnly yes`)       |
| `knownHostsFile` | No       | Pinned host-key file (`StrictHostKeyChecking yes`)        |

4. **Verify the Temporal schedule:** Confirm `agents-dispatch-tick` is
   registered and active in Temporal (`prod` namespace, `2 minutes` interval,
   `SKIP` overlap policy)
   ([`agents-dispatch.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/temporal/src/schedules/maintenance/agents-dispatch.ts)).
   Each tick calls
   [`DispatchController.tick`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/domain/dispatch/dispatcher.ts)
   to probe workers, reconcile finished sessions, and launch up to three queued
   assignments.

:::caution
Keep `AGENTS_DISPATCHER_AUTO_INTAKE_ENABLED` unset (`false`) unless automatic
backlog claiming is explicitly desired
([`config.ts`](https://github.com/shepherdjerred/monorepo/blob/main/packages/agents/src/server/config.ts)).
When `HERDR_RUNTIME_WORKERS` is empty, worker probes stay offline and queued
assignments wait until a worker is configured.
:::

## Related

- [The Tracker agent queue](/explanation/tracker-agent-queue/)
- [Homelab control-plane access](/reference/homelab-control-plane-access/)
- [Temporal schedule mechanics](/reference/temporal-schedules/)
