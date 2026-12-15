# justin-principal-engineer

Local macOS automation that turns the highest-priority eligible Tracker issue
into a reviewed pull request. Justin merges after the owner approves the current
head and the required checks pass.

The CLI is one-shot. `launchd` starts `reconcile` every minute. One coding turn
runs at a time, with up to three open PRs waiting for CI or review. Coding turns
run through the Codex SDK inside Docker using OpenAI API billing. GitHub App
credentials, CI access, commits,
pull requests, evidence uploads, approvals, and
merges stay on the host.

## Commands

| Command            | Effect                                             |
| ------------------ | -------------------------------------------------- |
| `doctor`           | Verify tools, Docker, labels, credentials, and App |
| `reconcile`        | Advance one queue or task transition               |
| `merge-ready <ID>` | Read-only readiness hook used by Git-Spice         |
| `daemon install`   | Install and load the 60-second LaunchAgent         |
| `daemon start`     | Load or immediately kick the LaunchAgent           |
| `daemon stop`      | Unload it without deleting state                   |
| `daemon status`    | Show service and task states                       |
| `daemon uninstall` | Unload and remove the plist; preserve task state   |

Runtime files live under
`~/Library/Application Support/justin-principal-engineer`. The configuration
contract is in `config.example.json`.

Set `agents.codex.openAiApiKey` to a 1Password reference for a key from the
dedicated Justin OpenAI project. Its enforced API spend limit is $50 USD per
UTC calendar month, with a spend alert at $40.

Configure `tracker.team` as `AI` and `tracker.url` with the private Tracker
endpoint. Justin takes unassigned Backlog and Todo issues or explicit handoffs
with `agent:codex`. Tracker priority determines which eligible issue runs next,
with the oldest issue first on ties and unprioritized issues last. Queue reads
and writes use `toolkit tracker`. Mutations identify the runner as
`justin:<issue identifier>` and record the configured model.
Build and install the matching toolkit with
`bun run --cwd packages/toolkit build` and
`bun run --cwd packages/toolkit install:local` before restarting the runner.

New task checkouts live in `tasks.noindex` so macOS Spotlight excludes their
source files and build output. Existing tasks retain their saved checkout paths
under `tasks`; the runner does not move active checkouts. Keep that legacy
directory in Spotlight Search Privacy while those tasks remain in use.

Configure Woodpecker's `apiToken` as an `op://` reference and its `baseUrl` and
numeric `repoId` for the intended CI repository. Dev and launchd pass all three
connection details to PR health; missing connection details fail configuration
validation before the runner claims a task.

## Development

Run from this package directory after configuring the runner:

```bash
bun src/cli.ts daemon stop
bun run dev
```

`dev` first checks native OpenAI model access through the shared LLM runtime and
that the configured Woodpecker repository ID matches `repository.slug`. It also
checks GitHub App repository and branch protection access using the bot identity.
Credential failures stop startup before a task is claimed. `doctor` performs
the same checks, and each coding turn checks OpenAI again before installing or
building container dependencies.
Each scheduled or development reconcile checks GitHub access under the local
lock before selecting or advancing a task, so revoked permissions stop new work.

`dev` runs the real configured Tracker queue in the foreground, using the same
durable task state as the LaunchAgent. It injects credentials through `op run`
on every turn. It refuses to start while the LaunchAgent is loaded.

Each reconcile starts a fresh Bun process from your current checkout. Saving a
TypeScript file under `src/` queues an immediate reload. Saves during a turn
wait until that turn finishes, so a reload cannot interrupt publication or
orphan a Docker agent. The terminal shows agent stages, elapsed time, and task
phases. Idle runs poll every five seconds; use `--interval-seconds 60` to slow
the loop down. Ctrl-C drains the current turn and exits with state preserved.

Startup builds the host Toolkit as an executable Bun source bundle and puts it
first on the reconcile's command path. This avoids macOS native executable
signing during iteration. Review parsing and host workflow changes therefore
use the development tree without replacing the installed Toolkit.
Restart `dev` after changing Toolkit source to rebuild that binary.

Dev agent containers read Justin's source and package manifest from this
checkout, mounted read-only outside the editable task workspace. Their
dependencies still come from the task clone's Linux install. Source edits to
the container runner therefore take effect on the next agent turn too. Changes
to dependency versions or other workspace packages require updating the task
checkout and its lockfile; editing the dev supervisor itself requires restarting
`dev`.

For one foreground reconcile with local source:

```bash
bun run dev:once
```

These commands process the live priority queue and can publish or merge PRs.
Use the focused tests below for isolated verification. See the setup guide
for configuration and explicit handoffs.

Run focused checks separately:

```bash
bunx turbo run build typecheck test lint \
  --filter=@shepherdjerred/justin-principal-engineer
```

When finished, restore the installed service with `bun src/cli.ts daemon start`.

## Publication checks and recovery

Before publishing, the host independently runs build, typecheck, test, and lint
in a Docker container without forwarding provider or GitHub credentials. It
selects affected workspaces from the base revision's package inventory and checks
the entire branch, including earlier commits. Root changes and new workspaces
run the repository verification command. Failed checks block publication.

The default verification image is the pinned private Docker Hub `ci-base` image.
The host must have a Docker Hub reader login in its Docker credential store;
registry credentials stay on the host and are not forwarded into the container.

The PR reports the exact host-run command and its successful exit status. Agent
summary and verification text remain excluded from public metadata because the
agent sees private Tracker comments. Changed files are checked for private
comment content before and after verification. Local checks do not replace
exact-head Woodpecker CI or the ticket's merge authorization.

## Scoped DevEx work

An issue must belong to the `AI` team's `Developer Experience` project and
carry both `agent:codex` and `agent:autonomous`. The host also resolves the
typed `justin_autonomous_devex_enabled` flag before work, publication, and
merge. Live CLI and LaunchAgent runs default to `FEATURE_FLAGS_MODE=flags`,
`FLAGS_URL=https://flags.tailnet-1a49.ts.net`, and
`FLAGS_DEPLOYMENT=justin/prod` unless overridden in the environment. For local
development with `FEATURE_FLAGS_MODE=disabled`, explicitly list issue
identifiers in `autonomy.enabledIssueIdentifiers`. A resolved Flags `false`
overrides that file authorization.

The host checks the entire branch against the base revision's workspace
inventory. Autonomous changes are limited to source, tests, README files, and
the package manifest in one existing workspace, plus related wiki pages.
Manifest metadata and test registration are allowed; the host compares actual
dependency declarations and resolution fields against the base revision.
The runner rejects changes
to infrastructure, dependencies, credentials, agent instructions, release and
review controls, or Justin itself. Scope violations block publication and merge.

The delivery mode is persisted when a task is claimed. Legacy state defaults
to `owner_approved`; labeling an already active task does not silently change
its authority. Requeue a parked task with the autonomous label to opt it in.
An existing PR receives a fresh coding turn against the current ticket,
comments, and review findings before autonomous publication or merge. This
uses a remaining repair turn and preserves the existing repair budget.

One initial coding turn and three follow-up repair turns are allowed. A repair
counts when the coding process starts, before its output is available. CI logs
and provider-specific Codex and CodeRabbit finding keys feed those repairs.
Only findings the agent reports addressed are resolved, with a visible audit.
The repository's existing automated review policy remains authoritative.

All PRs wait for the pinned owner's approval of the current head. For scoped
DevEx work, the host readiness hook also rechecks the issue, flag, and full
branch scope. Git-Spice binds the merge to the approved head. Tracker completes
after GitHub confirms the merge and the host verifies base-branch ancestry.

Scoped DevEx policy violations and external blockers use `agent:blocked`.
Temporary failures retry after 5, 15, then 60 minutes, capped at hourly.
Status and Tracker show the reason and next retry. A task with no remaining
repair turns can pass and wait for updated context.

After fixing an external blocker or authorizing a policy correction, use
`bun packages/justin-principal-engineer/src/cli.ts retry AI-123` to queue an
immediate retry. It rechecks issue authorization and publication scope under
the reconcile lock, preserves completed work, and resumes the recorded phase.
It does not reset the coding budget or replenish exhausted repair turns.

CI authorization rejection, skipped or declined pipelines, and cancelled
pipelines park owner-approved tasks with `agent:needs-human` and preserve their CI phase and
checkout. Ordinary failing checks still enter a coding repair turn. Release
the required CI fix through GitOps or rerun the interrupted pipeline, then
remove `agent:needs-human` to resume. The CI extension names Justin's exact
`justin-principal-engineer[bot]` identity; forks and untrusted senders remain
rejected. Autonomous tasks use the blocked recovery described above.

## Passes and monitoring

Justin can pass when it cannot implement or verify a task. The issue stays open
with `agent:needs-human` and a Tracker note. Justin closes its PR, if present,
and preserves the branch. A title or description change or a new or edited human
comment makes the issue eligible again. Justin reuses the PR and waits for fresh
approval after reopening it.

Use `daemon status --json` to inspect task phases. Structured events stay under
the runner's local log directory. Grafana shows queue depth, wait durations,
outcomes, reconcile freshness, and Codex usage.

See [Run the agent queue](../docs/wiki/src/content/docs/how-to/run-the-tracker-agent-queue.md)
for setup and operation.
