# toolkit

`toolkit` is the command entrypoint for the complete monorepo stack. It gives
native platform CLIs stable monorepo defaults and retains the workflows that
only make sense in this repository: deployment tracing, PR health and review
media, alert/error triage, screenshots, and Discord sessions.

See [AGENTS.md](AGENTS.md) for implementation invariants and contributor notes.

## CI dependencies

The `build` task checks the complete CLI. Agents, homelab and Temporal's CI
test groups use `^build:library` for dependencies they read as source. That
edge includes the normal build for other workspaces. For Toolkit it omits
Merge, git-spice and CI command code while retaining shared helpers and their
dependencies. Toolkit has no code generator.

When adding an import, run `bun run check-unhashed-reads` at the repository
root. If a source consumer needs one of those commands, include its inputs in
the library hash or use the full build dependency for that consumer.

## Install and run

```bash
# Run from source
bun run src/index.ts pr health

# Compile a standalone binary to dist/toolkit (ad-hoc signed on macOS)
bun run build

# Install globally to ~/.local/bin/toolkit
bun run install:local
```

A stamped install requires a clean checkout. It verifies that the worktree
and index match the revision before compilation and before replacing the
installed binary. The device updaters use `bun run install:local --if-stale`
to skip a matching installation and run a frozen workspace install before
rebuilding. Use `bun run install:local --preview` to try uncommitted edits in
an installed binary without claiming a commit in `toolkit --version --json`.

On Windows, `install:local` installs native x64 `toolkit.exe` and
`agent-launch.exe` in `%USERPROFILE%\.local\bin`. Mise provisions Bun 1.5.0
for the launcher's AOT build independently of the workspace version.
The Windows shells use this small build of `llm proxy env` to load each
agent's proxy and CA settings. The installed Toolkit handles the trusted
local session hooks before loading the full command dispatcher.

On a Mac with the Developer ID signing identity, run `bun run install:local`
from a clean checkout of the desired revision. Transfer the installed, signed binary to the
recipient over authenticated SSH. From the same checkout revision on the
recipient, run `bun run install:local --from-signed-artifact /path/to/toolkit`.
The recipient verifies the staged binary's Developer ID, architecture,
full Git commit, and build-input digest before replacing its installed binary.
Use `toolkit --version --json` to inspect the full build stamp.

After installing, `install:local` restarts the host's agent reporter so it runs
the new binary: the `com.jerred.agent-reporter` LaunchAgent on macOS, or the
`ToolkitAgentReporter` task on Windows, where it waits for the old process to
exit and a new one to appear. A host without a loaded reporter prints that the
restart was skipped. If the restart fails, the command fails and says that the
binary was installed.

## Delivery

`toolkit deploy` uses the Delivery service's shared API and validated contracts.
PostgreSQL owns release selections and deployment history. Desired, observed,
and accepted releases are distinct states; an accepted build is not proof that
an environment is running it.

```bash
toolkit deploy whoami
toolkit deploy status --json
toolkit deploy selected <ENVIRONMENT_ID> --json
toolkit deploy approvals --json
toolkit deploy list [ENVIRONMENT_ID] --service <SERVICE_ID> --status <STATUS> --cursor <CURSOR> --json
toolkit deploy versions arcade
toolkit deploy inventory --json
toolkit deploy diff none <VERSION_SET_ID>
toolkit deploy start <ENVIRONMENT_ID> <VERSION_SET_ID> --request-id <REQUEST_ID>
toolkit deploy promote <SOURCE_ENVIRONMENT_ID> <DESTINATION_ENVIRONMENT_ID>
toolkit deploy approve <DEPLOYMENT_ID> --reason "Reviewed release and checks"
toolkit deploy wait <DEPLOYMENT_ID> --timeout 900 --json
toolkit deploy candidates <ENVIRONMENT_ID> --json
toolkit deploy rollback <ENVIRONMENT_ID> <DEPLOYMENT_ID>
toolkit deploy monitor <ENVIRONMENT_ID> --json
toolkit deploy workers list <ENVIRONMENT_ID> --json
toolkit deploy workers baseline --file <REVIEWED_BASELINE_JSON> --machine
toolkit deploy workers adopt --file <REVIEWED_ADOPTION_JSON> --machine
toolkit deploy workers retire <ENVIRONMENT_ID> <WORKER_ID> --request-id <REQUEST_ID>
toolkit deploy workers recover <DEPLOYMENT_ID> --machine --expected-generation <GENERATION> --reason "Inspect the exact quarantined operation independently"
toolkit deploy workers recovery <INTENT_ID> --json
toolkit deploy forum publish --file <PRIVATE_BUNDLE_DESCRIPTOR> --machine
toolkit deploy forum baseline --file <ORIGINAL_BASELINE_DESCRIPTOR> --machine
toolkit deploy forum inspect <INTENT_ID> --json
toolkit deploy forum recover <DEPLOYMENT_ID> --machine --expected-generation <GENERATION> --reason "Inspect and settle the frozen forum release under retained ownership"
toolkit deploy forum recovery <INTENT_ID> --json
toolkit deploy sites recover <DEPLOYMENT_ID> --machine --expected-generation <GENERATION> --reason "Inspect and settle the frozen archive under retained ownership"
toolkit deploy sites recovery <INTENT_ID> --json
toolkit deploy platform request --file <REVIEWED_INTENT_JSON>
toolkit deploy platform control-plane --file <REVIEWED_CONTROLLER_JSON> --machine
toolkit deploy platform recover <DEPLOYMENT_ID> --machine --expected-generation <GENERATION> --reason "Independently settle the original native infrastructure operation"
toolkit deploy platform recovery <INTENT_ID> --json
toolkit deploy platform recovery-approve <INTENT_ID> --plan-fingerprint <HASH> --decision approved --reason "Reviewed exact saved recovery plan and state"
```

`selected <ENVIRONMENT_ID>` reads the environment's desired, observed, and accepted
selection pointers along with the accepted `VersionSet` component revisions (`null`
before the first accepted release). `approvals` lists pending and recent deployment
and saved-plan approvals. `list [ENVIRONMENT_ID]` lists deployments across all
environments or one target environment (`<ENVIRONMENT_ID>` or `--environment <ID>`,
not both), with optional `--service <ID>`, `--status <STATUS>`, and `--cursor <CURSOR>`
pagination flags.

The default endpoint is `https://delivery.tailnet-1a49.ts.net`; override bootstrap
with `--url`, `DELIVERY_URL`, or `[delivery].url` in the toolkit config. Requests
use the identity supplied by trusted Tailscale ingress. Toolkit never supplies
identity headers. Production approvals and rejections require a human identity.

Machine operations explicitly use `--machine`, which resolves
`DELIVERY_API_TOKEN` through the credential broker. Its default locator selects
the provisioned `DELIVERY_ADMIN_TOKEN` field of the Delivery service item in the
homelab 1Password vault. A `[credentials].DELIVERY_API_TOKEN` locator can select a
different provisioned credential. The token must have the necessary server-side
scopes. Machine tokens cannot approve production releases, including admin tokens.
There is no token command-line option and credentials are never printed.
`deploy attest --machine` resolves `DELIVERY_ATTEST_TOKEN` instead: the Delivery
service item's `DELIVERY_ATTEST_TOKEN` field, an operator identity with the
`attest` scope that the executor never holds. Delivery refuses attestations
from executor credentials.

Platform recovery keeps the original failed result and held ownership while a
bounded independent runner inspects the native targets. A partial OpenTofu
recovery records an encrypted saved plan; the human approval above binds its
public fingerprint and never accepts replacement bytes. Routine stack policies
remain automatic. `recovery-approve` rejects `--machine`, including admin tokens.
If a Discord OpenTofu Workflow failed while awaiting approval, add
`--failed-approval-proof` to `platform recover` with the reviewed deployment ID
and exact generation. This requests independent proof of the terminal failure,
absence of approval or apply, and unchanged OpenTofu state before releasing
the environment for a fresh deployment. It pins the currently accepted
`temporal-workers/prod` revision. Request the intent after a worker revision
that implements this proof has been accepted.
Control-plane upgrade requests are admin-only and always target the separately
owned `delivery-control-plane/prod` environment.

Mutations use the currently read environment generation unless
`--expected-generation` is supplied. Concurrent changes are rejected by the
service. Use `--request-id` to repeat a request after a lost response; generated
request IDs are printed to stderr before submission. Cancellation waits for a
safe boundary. Retry creates a new attempt and reevaluates required approval.
Rollback names the deployment whose accepted selection it restores; it does not
restore persistent data.

`workers baseline` submits an admin-only `adopt-worker` intent containing an
exact full-app version set, environment generation, request ID, and
`workerBaseline: { artifactIds, candidateArtifactId }`. It verifies existing hosts
independently, including a routed worker older than the current Activity image.
It establishes retained host identities without changing or accepting the full
application release. Its completion requires executor observations, and it cannot
be selected as an application rollback target.

Worker adoption is admin-only and references an original qualified artifact and
its accepted introducing deployment, an exact environment generation, a request
ID, and a fixed `central`, `scout-beta`, or `scout-prod` target. It accepts no pod
specifications or secret values. `workers list` preserves original artifact/build
identity and distinguishes desired hosted workers from retained zero-host rows.
Retirement reads both environment and worker generations; override the latter
with `--expected-worker-generation` for an explicit compare-and-swap. The request
freezes a normal deployment and requires production approval where applicable.
Only executor-side fresh routing and drainage proof may authorize scale-to-zero;
requesting or approving retirement does not stop a host. A canceled or failed
retirement requires a new retirement request rather than the generic retry command.

Worker recovery creates an admin-authorized inspection intent bound to the reviewed
environment generation and immutable deployment/pool identities. Its independent
executor verifier must observe all operations settled, exact original hosts and
stable routing before completing the intent. Completion releases quarantine while
preserving the original failed result; it does not accept a release or change
worker replicas. The same verifier has an operator entrypoint for a Workflow-worker
outage and uses a separate scoped executor credential, never the admin intent as proof.

Minecraft releases restart the retained world volume. `toolkit deploy minecraft`
is refused. Scheduled Velero backups are the only backup. An image rollback is
that same restart and does not restore an older world.

Forum publication uses the separately brokered `DELIVERY_PUBLISHER_TOKEN`;
baseline requests use the admin credential. Publication registers immutable private
licensed bytes for independent qualification and cannot adopt a runtime or approve
a release. The read-only baseline descriptor includes request ID, environment ID,
expected environment generation, qualified original image/bundle artifact IDs and
a reason. Native completed Job, Pod digests, installed XF and bundle observations
come from the API's independent authenticated inspector. `forum inspect` reads the
same immutable proof shown in the UI; the baseline never invents deployment acceptance.

`sites recover` and `forum recover` request a separate admin-authorized recovery
intent for a failed or canceled release that retains its target lock. Requests
bind the reviewed environment generation and reason; the caller supplies no
native observations. Inspection and bounded repair retain the original archive
or forum inputs. Independent native readback and generation checks govern
settlement. A failure or refusal keeps ownership; successful recovery releases
quarantine while preserving the failed deployment and accepted pointers.
The matching `recovery` command and UI expose frozen operation identities,
native receipts and refusal reasons. This path cannot authorize an image-only
database rollback or delete a foreign maintenance lock.
The request does not start automation. Pause the `delivery-dispatch` and
`delivery-housekeeping` Schedules and run
`bun packages/temporal/scripts/rollout/content-delivery-recovery.ts --intent <ID>
--action inspect|repair --context admin@torvalds --url <DELIVERY_URL>` through
the existing operator credentials. The command journals and stops the ordinary
Activity host before effects and restores it after independent settlement.
Retry the same intent after interruption; do not manually pre-scale the host.
Static repair resolves `DELIVERY_SITE_ACTIVATOR_ACCESS_KEY_ID` and
`DELIVERY_SITE_ACTIVATOR_SECRET_ACCESS_KEY` from the dedicated activator item,
and `CLOUDFLARE_API_TOKEN` from the six-zone cache-purge item. An absent purge
credential stops recovery; the general `CF_API_TOKEN` is not a fallback.

All commands support `--json`. `wait` polls in the foreground and returns 0 for
success, 1 for a failed/canceled deployment, and 2 when its deadline expires.
Other errors return 1. Timeout never reports a queued or approving deployment as
failed. Run `toolkit deploy --help` for every operation.

### Model verbs

These verbs drive the Delivery model (`packages/delivery/docs/model.md`). A
selection is one set revision, recipe revision and configuration revision;
within an environment it is named by the deployment that froze it.

```bash
toolkit deploy start <ENVIRONMENT_ID> <SET_REVISION_ID> [--override]
toolkit deploy approve <DEPLOYMENT_ID> --override --reason "Reviewed the ineligible set revision"
toolkit deploy promote <SOURCE_ENVIRONMENT_ID> <DESTINATION_ENVIRONMENT_ID>
toolkit deploy candidates <ENVIRONMENT_ID>
toolkit deploy rollback <ENVIRONMENT_ID> <DEPLOYMENT_ID>
toolkit deploy rebind <ENVIRONMENT_ID> --recipe <RECIPE_REVISION> --configuration <CONFIGURATION_REVISION>
toolkit deploy monitor <ENVIRONMENT_ID>
toolkit deploy retire <SERVICE_ID> --reason "Replaced by Arcade" --machine
toolkit deploy catalog reconcile [--file <CATALOG_DOCUMENT_JSON>] --machine
toolkit deploy attest <DEPLOYMENT_ID> --stage <STAGE> --evidence <EVIDENCE_JSON> --machine
toolkit deploy approve-plan <DEPLOYMENT_ID> --reason "Reviewed the saved plan's changes"
toolkit deploy reject-plan <DEPLOYMENT_ID> --reason "Why the saved plan must not apply"
toolkit deploy recover <DEPLOYMENT_ID> --expected-generation <N> --reason "Inspect the target and settle ownership" [--step <STEP>] [--operation-id <ARGO_OPERATION_UUID>] --machine
toolkit deploy recovery <INTENT_ID>
toolkit deploy recovery --pending
toolkit deploy recovery <INTENT_ID> --abandon --reason "Why nothing needs this intent" --machine
```

`start` requests an exact set revision the way the recipe the release
freezes realises it: `deploy`, or `channel-publish` and `operator-run` for
those recipe kinds. A release freezes the environment's declared recipe and
configuration, so a registered catalog change ships with it; `rebind` applies
one to the accepted set revision alone. It takes that kind
from the environment detail's `releaseKind`, which reads the stored kind as
admission does, so a v1 `manual` pipeline is a `deploy` although the
selection view names it `operator-run`. `--override` asks for the approval a non-eligible `deploy`
needs, such as a set revision never accepted in the promotion source;
`approve --override` and `reject --override` decide it. `promote` takes the source's accepted selection and names no set
revision. `candidates` lists accepted selections, newest first, and states why
each excluded one would lower a forward-only configuration key or cross a
point-of-no-return step; the accepted one can be re-asserted. `rollback` reads that list and refuses an excluded or
unknown deployment with the server's reason before it sends anything. `rebind`
keeps the accepted set revision and moves to the named recipe or configuration
revision; it names at least one. These requests read the environment's binding
generation unless `--expected-generation` pins it. `monitor` prints the accepted
deployment's monitor: state, policy, the declared evidence thresholds and the
latest observation with its firing alarms.

`retire`, `catalog reconcile` and `recover` require the admin credential. `catalog reconcile` reads the
catalog document `--file` names, or without `--file` builds the committed one
of the monorepo checkout it runs in with `loadCatalogDocument()` from
`@shepherdjerred/ops-model/delivery-catalog/files.ts`, reading the core and
revision files from that checkout. It validates the document
against the catalog contract, prints its catalog revision before sending, and
exits 1 when the server refuses any entry. `recover` creates the one recovery intent of a
`recovery-required` deployment, bound to the expected binding generation and,
for a compound target, the named sub-step. With `--operation-id`, it then
settles an ordinary Argo intent by independent readback of that exact
inspected operation. `recovery` reads an intent and its inspection evidence. `recovery --pending` lists every pending intent, oldest first. With `--abandon`, it closes a pending intent whose deployment already ended without needing recovery; the server refuses while the deployment is still recovery-required, a producer barrier is unrestored, or a recovery Workflow owns the intent, and abandoning releases nothing.
`approve-plan` and `reject-plan` record the one decision on the exact saved
plan a model `tofu` recipe's approve step waits on: each reads the digest from
the deployment's saved plan and requires a human identity. A rejection
discards the plan and ends the deployment failed without applying. Once a
decision settled the approve step, a repeated command names the digest that
decision bound, so retrying after a lost response returns the same settled
decision instead of failing for want of a saved plan. `attest`
records operator-attested evidence for one stage of an `operator-run`
deployment; the evidence file is a JSON array of evidence entries, and the
command uses the attestor credential `DELIVERY_ATTEST_TOKEN`, which the
executor never holds.

`catalog reconcile` is how definitions reach Delivery. Two older verbs register
one pipeline revision or environment outside the catalog, with an admin
machine credential:

```bash
toolkit deploy pipeline register <PIPELINE_REVISION_ID> --file <DEFINITION_JSON> --machine
toolkit deploy environment register --file <ENVIRONMENT_JSON> --machine
```

Their files conform to the shared Delivery contracts. After either one,
`handover-context` refuses until the next catalog reconcile, because the
record no longer matches the reconciled catalog.

## Tracker

`toolkit tracker` talks directly to the private tracker over tRPC and needs no
credential. Reads never observe an actor. Mutations identify each native AI
session; resumed sessions retain their key and votes remain idempotent.

```bash
toolkit tracker whoami --json
toolkit tracker issue search "browser bootstrap" --team AI --all-states --include-archived --json
toolkit tracker issue list --team AI --project developer-experience --label Improvement --limit all --json
toolkit tracker issue list --team AI --kind bug --effort xs --effort s --urgency high --sort effort --json
toolkit tracker issue list --team AI --sort kind --sort-dir desc --json
toolkit tracker issue create --team AI --title "Tool: failure" --kind improvement --urgency medium --impact high --effort s --description-file /tmp/issue.md
toolkit tracker issue vote AI-26 --note "Blocked tracker UI verification"
toolkit tracker issue update AI-26 --state started --priority auto --expected-revision 3
toolkit tracker issue create --team AI --title "Sub-task" --parent AI-26 --due 2026-12-01
toolkit tracker issue update AI-27 --parent none --due none --effort none
toolkit tracker issue bulk-update AI-27 AI-28 SJ-4 --state started --effort m --add-label agent
toolkit tracker issue list --team AI --parent AI-26 --sort due
toolkit tracker issue list --team AI --overdue --due-after 2026-01-01
toolkit tracker view create --name "My work" --icon inbox --input-json '{"states":["started"],"sort":"due"}'
toolkit tracker view list --team AI
toolkit tracker issue comment add AI-26 --body-file /tmp/comment.md
toolkit tracker issue attach AI-26 /tmp/screenshot.png
```

Every command accepts `--json` and `--url`. Settings resolve from environment,
`~/.toolkit/config.toml`, then defaults: `TRACKER_URL` / `[tracker].url` and
`TRACKER_ACTOR_NAME` / `[tracker.actor].name`. Noninteractive scripts set both
`TRACKER_ACTOR_KEY` and `TRACKER_ACTOR_KIND` (`human`, `agent`, or `runner`).
CLI `--actor-key`, `--actor-kind`, and `--actor-name` override those values.
`TRACKER_ACTOR_MODEL`, `TRACKER_ACTOR_PLAN`, and `TRACKER_PARENT_ACTOR_KEY` add
optional metadata. Arbitrary environment variables are never recorded.

Codex uses `CODEX_THREAD_ID` directly. Grok uses `GROK_SESSION_ID` directly;
`GROK_AGENT` still fails closed when that session id is missing. Antigravity
uses `ANTIGRAVITY_CONVERSATION_ID` (or `ANTIGRAVITY_TRAJECTORY_ID`);
`ANTIGRAVITY_AGENT` fails closed when neither is set. Muse (`MUSE_SESSION_ID`)
falls back to the per-launch `AGENT_LAUNCH_ID` UUID exported by `agent-exec`
when `AGENT_CLI` (or `AI_AGENT`) names `muse`; harnesses with native session
hooks never fall back to `AGENT_LAUNCH_ID`. The dotfiles install a Claude
SessionStart hook through `CLAUDE_ENV_FILE`. It forwards the native session ID
and selects the child harness when another harness launched it. An earlier
session id wins when several are set, unless `TRACKER_ACTOR_HARNESS` names the
child. Agent environments (including
`agent-exec` git/GitHub config paths and harness markers) never default to a
human identity in interactive PTYs and refuse `human:*` actor keys or
`TRACKER_ACTOR_KIND=human`.
Claude model detection reads only the transcript explicitly provided by that
session's hook. Missing session identity fails with an actionable error.
Install the compiled toolkit before activating these hooks; existing sessions
need a restart or their explicit native session environment.

`--kind <bug|feature|improvement|ops|research>`, `--urgency <high|medium|low>`,
`--impact <high|medium|low>`, and `--effort <xs|s|m|l|xl>` are native issue
fields (case-insensitive). Pass `none` on `update` or `bulk-update` to clear a
dimension, or repeat the flags on `list` and `search` (including `none` for
unset issues) and sort with `--sort kind|urgency|impact|effort`. Tracker derives `priority` automatically from
`urgency` and `impact` unless a manual override `--priority <0..4>` is set;
`--priority auto` clears a manual override and restores derived priority.

`--parent` makes an issue a sub-issue of another issue in the same team, up to
five levels deep; `issue view` shows the parent and the sub-issues. Due dates
are calendar days (`YYYY-MM-DD`) with no time zone. `--overdue` matches issues
due before `--today`, which defaults to this machine's local date, whatever
their state; combine it with `--state` to exclude finished work. A saved view
stores issue-list parameters as JSON keyed like the `issues.list` input, plus
the display keys `group` and `view`.

`issue bulk-update <ID...>` applies one patch to up to 250 issues in one
transaction: every issue changes or none does. It takes the `issue update`
patch flags except `--title`, `--description` and `--expected-revision`, and
passes `--state` through so each issue's team resolves its own state.

`tracker api <procedure> --input-json '<JSON>'` is the query escape hatch;
`--mutation` adds the same validated actor. Additional catalog mutations use
this API. `tracker --help` lists the complete command tree.

## Flags

`toolkit flags` reads and writes the first-party flag service through its typed
tRPC management API (`/trpc`; the types come from
`@shepherdjerred/flags/trpc-contract.ts`). Humans reach it over the tailnet,
and the service takes their identity from the proxy. The command does not send
a login header. Every call sends the service origin so a human write passes the
same-origin check. `--machine` resolves
`FLAGS_MACHINE_TOKEN` through the credential broker (defaulting to the
`flags-auth` item in the homelab 1Password vault unless set in the environment
or `[credentials].FLAGS_MACHINE_TOKEN`), sends it as a bearer with the advisory
audit label `X-Flags-Actor: toolkit`, and never prints that token. Evaluation stays credentialless; this command uses the management
API.

```bash
toolkit flags deployments --json
toolkit flags list scout/prod
toolkit flags get scout/prod dares_enabled --json
toolkit flags diff --json
toolkit flags apply --file reviewed.json --machine
```

Every command accepts `--json` and `--url`. The service URL resolves from
`--url`, then `FLAGS_URL`, then `[flags].url`, then
`https://flags.tailnet-1a49.ts.net`. `diff` exits 0 when every deployment
matches the managed inventory and 1 when a flag is missing, extra, drifted, or
holds a live value that fails its variant value schema (each issue is printed).
`apply` exits 2 on a revision conflict and writes nothing. It exits 1 and prints
each `key path: message` when Flags refuses an undeclared key, a wrong type, or
an invalid variant value; nothing is written.

## Experiments

`toolkit experiments` plans trials, records evidence, and reads or updates the
review history for **Hub â†’ Experiments**. Use `--json` for compact machine-readable
output. Records include the current `revision` and a canonical Hub `url`.

```bash
toolkit experiments list --view due --json
toolkit experiments list --view running --q 'CI cancellation' --json
toolkit experiments show <ID> --json
toolkit experiments create --file plan.json [--owner <NAME>] [--start] --json
toolkit experiments edit <ID> --expected-revision <REV> --file changes.json
toolkit experiments start <ID> --expected-revision <REV>
toolkit experiments discard <ID> --expected-revision <REV> [--reason "Invalid premise" | --file discard.json]
toolkit experiments amend <ID> --expected-revision <REV> --file amendment.json
toolkit experiments link <ID> --expected-revision <REV> (--file link.json | --tracker AI-123 | --flag scout/prod:dares_enabled | --link-url https://... --label "PR #123")
toolkit experiments evidence <ID> --expected-revision <REV> (--file evidence.json | --note "Observed -35% write IOPS" [--link-url https://... --label "Grafana"])
toolkit experiments handoff <ID> --expected-revision <REV> (--file handoff.json | --to <ACTOR> [--note "Session ending"])
toolkit experiments review <ID> --expected-revision <REV> (--file review.json | --outcome keep --rationale "Met criteria" [--review-date YYYY-MM-DD] [--waive-evidence "Reason"])
```

Supply an action-specific JSON object through a file or `--file -` for stdin, or
use the inline flags on `discard`, `link`, `evidence`, `handoff`, and `review` (pass either `--file`
or inline flags, not both). `create` accepts a `title`, optional `owner`
(defaults to the current session actor when omitted; `--owner` overrides),
optional `reviewDate` in `YYYY-MM-DD` format, and an optional `plan`. Supply
`plan.change`, `plan.hypothesis`, `plan.scope`, `plan.successCriteria`,
`plan.measurementMethod`, and a review date before starting; pass `--start` on
`create` to validate the plan locally and start the experiment immediately.
`plan.baseline` and `plan.guardrails` are optional.

| Action     | JSON input                                                                                                                                                                                                     |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `edit`     | The draft fields to change.                                                                                                                                                                                    |
| `discard`  | Optional `reason` explaining why the draft was discarded.                                                                                                                                                      |
| `amend`    | `rationale` and a `plan` containing the fields to amend.                                                                                                                                                       |
| `link`     | `link` with one of `{"kind":"tracker","issue":"AI-123"}`, `{"kind":"flag","deployment":"scout/prod","key":"dares_enabled"}`, or `{"kind":"url","label":"Measurements","url":"https://example.com/"}`.          |
| `evidence` | A `note` and optional `link` or `flagChange`. A flag receipt contains `deployment`, `key`, `before`, `after`, `revision`, and `changedAt`.                                                                     |
| `handoff`  | `toOwner` (new owner actor key or operator name) and optional `note`. Transfers ownership atomically with revision checking.                                                                                   |
| `review`   | An `outcome` of `keep`, `revert`, `inconclusive`, or `extend`, and a `rationale`. Include a later `reviewDate` for `extend`. `keep` and `revert` require at least one evidence entry or `waiveEvidenceReason`. |

Use the latest revision from `show` for a new edit. If a write loses its
response, retry with the same `--request-id <UUID>`, revision, and payload.
Toolkit generates a request ID if you omit it. A review records the decision.
Carry out any resulting flag change through `toolkit flags`.

The default service uses the `EXPERIMENTS_MACHINE_TOKEN` credential broker.
For local or alternate services, set `EXPERIMENTS_MACHINE_TOKEN` for that
service and give its origin through `--url` or `EXPERIMENTS_URL`.

## Errors

`toolkit errors` reads and triages issues, events, stacktraces, and releases in
the first-party `@shepherdjerred/errors` service through its typed tRPC client
(`/trpc`, types from `@shepherdjerred/errors/trpc-contract`). Humans and
workstations reach the console over the tailnet (`ERRORS_URL`, defaulting to
`https://errors.tailnet-1a49.ts.net`) without a mandatory 1Password credential;
when `ERRORS_TOKEN` is set in the environment, requests send it as a Bearer
token without printing it.

```bash
toolkit errors overview --json
toolkit errors projects --json
toolkit errors project scout-for-lol --json
toolkit errors issues --project scout-for-lol --tab unresolved --limit 25 --json
toolkit errors issues --tab regressed --all --json
toolkit errors issue <ISSUE_UUID> --json
toolkit errors events <ISSUE_UUID> --limit 10 --json
toolkit errors event <EVENT_ID> --json
toolkit errors stacktrace <EVENT_ID>
toolkit errors stacktrace <EVENT_ID> --json
toolkit errors releases --project scout-for-lol --json
toolkit errors resolve <ISSUE_UUID...> --next-release --json
toolkit errors resolve <ISSUE_UUID...> --release 2.4.0 --json
toolkit errors reopen <ISSUE_UUID...> --json
toolkit errors mute <ISSUE_UUID...> --json
toolkit errors unmute <ISSUE_UUID...> --json
toolkit errors tracker-issue <ISSUE_UUID> --urgency high --impact medium --effort s --json
```

Every subcommand accepts `--json` and `--url`. `issues` accepts `--project`,
`--tab <unresolved|regressed|muted|resolved|all>`,
`--state <OPEN|RESOLVED|RESOLVED_NEXT_RELEASE|MUTED>`, `--q <query>`,
`--limit <n>`, and `--all` (following `nextCursor` across pages when `--all` or
`--limit` is set). `stacktrace` prints raw Markdown by default and the whole
`events.stacktrace` result when `--json` is passed. `resolve`, `reopen`,
`mute`, and `unmute` update a single issue through `issues.updateState` or
several through `issues.bulkUpdate`. `tracker-issue` creates or links an `AI`
team Tracker issue for an error group (`issues.createTrackerIssue`). A refused
call reads `Errors API error (<status>): <message>`.

## Analytics

`toolkit analytics` queries the first-party `@shepherdjerred/analytics` service
over tRPC (`/trpc`, credentialless over the tailnet). The service URL resolves
from `--url`, then `ANALYTICS_URL`, defaulting to
`https://analytics.tailnet-1a49.ts.net`. Every subcommand renders concise
Markdown tables by default and accepts `--json` and `--url`.

```bash
toolkit analytics schema [--site <key>] [--days 30] [--json]
toolkit analytics overview [--days 7|30] [--json]
toolkit analytics dashboard list [--json]
toolkit analytics dashboard show <id> [--days 90] [--site <key>] [--json]
toolkit analytics funnel --steps <e1,e2,...> [--window 30m|24h|7d] [--site <key>] [--days 30] [--json]
toolkit analytics retention --cohort <event> [--return <event>] [--interval day|week] [--tz UTC|America/Los_Angeles] [--days 90] [--json]
toolkit analytics friction [--site <key>] [--days 7] [--json]
toolkit analytics session <sessionId> [--json]
toolkit analytics events [--site <key>] [--event <name>] [--guild <id>] [--distinct-id <id>] [--limit 50] [--json]
toolkit analytics sql "<SELECT ...>" [--format markdown|json|csv] [--limit 250]
toolkit analytics pinterest [--days 30] [--json]
toolkit analytics ai-referrals [--site <key>] [--days 30] [--stage <stage>] [--limit 20] [--json]
toolkit analytics sites [--json]
```

Built-in dashboard IDs are `website-metrics`, `paid-acquisition`,
`scout-growth`, `scout-features`, `storm-product`, `streambot-usage`, and
`console-latency`.
`sql` runs inside the read-only `analytics_ro` PostgreSQL sandbox (10s timeout,
max 1000 rows, default 250) against `resolved_events`, `public_sites`,
`persons`, `daily_site_rollups`, `pinterest_entities`,
`pinterest_daily_metrics`, and `console_telemetry` (never raw `events` or `sites`).

## Mail

`toolkit mail` inspects and operates the first-party `@shepherdjerred/mail`
outbox over its tailnet admin tRPC API (`/trpc`, credentialless over Tailscale
ingress). The service URL resolves from `--url`, then `MAIL_URL`, defaulting to
`https://mail.tailnet-1a49.ts.net`.

```bash
toolkit mail list [--status <queued|sending|retrying|sent|failed|active|all>] [--client <id>] [--tag <tag>] [--q <text>] [--limit <1-200>] [--offset <N>] [--json]
toolkit mail show <MESSAGE_ID> [--json]
toolkit mail retry <MESSAGE_ID> [--json]
toolkit mail cancel <MESSAGE_ID> [--reason <text>] [--json]
```

Every subcommand accepts `--url` and `--json`. `retry` re-queues a `failed` or
`retrying` message; `cancel` transitions a `queued` or `retrying` message to
`failed` with an operator cancellation note.

## Support

`toolkit support` searches Support cases and submits changes for agent workflows.
The server returns the products, actions and case fields granted to the caller.
`--json` prints one JSON value per command.

```bash
toolkit support whoami --json
toolkit support list --product scout --state needs-reply --json
toolkit support view SUP-429 --json
toolkit support claim SUP-429 --expected-revision 7 --request-id claim-429 --json
toolkit support triage SUP-429 --priority high --expected-revision 8 --request-id triage-429 --json
toolkit support note SUP-429 --body-file note.md --expected-revision 9 --request-id note-429 --json
toolkit support draft SUP-429 --body-file reply.md --topic "Split ranked and ARAM notifications" \
  --evidence-file sources.json --expected-revision 10 --request-id draft-429 --json
toolkit support suggest-link SUP-429 AI-2461 --expected-revision 11 --request-id link-429 --json
toolkit support watch SUP-429 --once --json
```

Set the base URL through `--url` or `SUPPORT_URL`. The default is
`https://support.tailnet-1a49.ts.net`, where Toolkit can load the scoped
agent credential from 1Password. A `SUPPORT_AGENT_TOKEN` environment variable
overrides the managed credential and is required for a custom URL.
Case changes use the native harness session for attribution. Runners with a
stable identity may set `AGENT_KEY` and `AGENT_KIND=runner`.

Use the latest case revision for a new change. After a timed-out mutation,
resend the same payload with the same request ID to retrieve its result.
If a revision conflicts, read the case and reconcile the change before
submitting with a new request ID. For list and watch, use the returned
`nextCursor` as `--cursor` to resume. `watch --once` reads a bounded page.

Draft evidence is an optional JSON array of entries with `path`, `revision`
and optional `summary`. Use deployed code evidence and generic topics when
case text is restricted. The operator reviews draft text and Tracker link
proposals in Support before any customer reply or engineering link is applied.

## Golink

`toolkit golink` lists, inspects, creates/updates, and deletes first-party `go/`
short links over `@shepherdjerred/golink`'s tailnet tRPC API (`/trpc`,
credentialless over Tailscale ingress). The service URL resolves from `--url`,
then `GOLINK_URL`, defaulting to `https://go.tailnet-1a49.ts.net`.

```bash
toolkit golink list [--kind <manual|ingress|site|alias|shortcut>] [--q <text>] [--json]
toolkit golink get <SHORT> [--json]
toolkit golink upsert <SHORT> <TARGET_URL> [--json]
toolkit golink delete <SHORT> [--json]
```

Every subcommand accepts `--url` and `--json`. Writes (`upsert` and `delete`)
require `golink-writes-enabled` on the server.

## Charts

`toolkit charts` inspects and manages first-party Helm chart releases hosted by
`@shepherdjerred/charts`. The service URL resolves from `--url`, then
`CHARTS_URL`, defaulting to `https://charts.tailnet-1a49.ts.net`.

```bash
toolkit charts list [--query <text>] [--json]
toolkit charts show <NAME> [VERSION] [--json]
toolkit charts summary [--json]
toolkit charts yank <NAME> <VERSION> [--reason <text>] [--execute] [--force] [--json]
toolkit charts unyank <NAME> <VERSION> [--execute] [--json]
```

Every subcommand accepts `--url` and `--json`. `yank` and `unyank` default to
dry-run (`dryRun: true`); pass `--execute` (or `--no-dry-run`) to apply the
mutation, and provide the dedicated Bearer token in `CHARTS_YANK_TOKEN`
(separate from the upload Basic Auth credential).

## CI Cache

`toolkit ci-cache` inspects and purges namespaces in `@shepherdjerred/ci-cache`.
The service URL resolves from `--url`, then `CI_CACHE_URL`, defaulting to
`https://ci-cache.tailnet-1a49.ts.net`.

```bash
toolkit ci-cache summary [--json]
toolkit ci-cache namespaces [--json]
toolkit ci-cache entries [--namespace <ns>] [--sort largest|recent] [--limit <n>] [--json]
toolkit ci-cache purge <NAMESPACE> [--batch-size <n>] [--execute] [--confirm-namespace <ns>] [--json]
```

Every subcommand accepts `--url` and `--json`. `purge` defaults to dry-run
(`dryRun: true`), rejects wildcard namespaces (`*` or `all`), requires
`TURBO_TOKEN` as `Authorization: Bearer`, and requires
`--confirm-namespace <NAMESPACE>` matching `<NAMESPACE>` when `--execute` is
passed.

## Test Engine

`toolkit test-engine` queries `@shepherdjerred/test-engine` over tRPC (`/trpc`).
The service URL resolves from `--url`, then `TEST_ENGINE_URL`, defaulting to
`https://tests.tailnet-1a49.ts.net`.

```bash
toolkit test-engine summary [--window <7|14|30>] [--trigger <pr|main|nightly|local>] [--json]
toolkit test-engine runs [--workflow <name>] [--branch <name>] [--status <status>] [--test-class <class>] [--trigger <trigger>] [--limit <1..200>] [--json]
toolkit test-engine show <RUN_ID> [--json]
toolkit test-engine flaky [--window <7|14|30>] [--workspace <name>] [--runner <runner>] [--limit <1..200>] [--json]
toolkit test-engine slow [--window <7|14|30>] [--workspace <name>] [--runner <runner>] [--limit <1..200>] [--json]
```

Every subcommand accepts `--url` and `--json` for machine-readable output.

## Reports

`toolkit reports` queries Hub's read-only reports API (`/api/v1/reports/*`).
The service URL resolves from `--url`, then `HUB_URL`, defaulting to
`https://hub.tailnet-1a49.ts.net`.

```bash
toolkit reports list [--tab <all|reports|digests|agent-tasks|incidents>] [--schedule <id>] [--mailbox <addr>] [--verdict <verdict>] [--delivery <status>] [--has-pr] [--query <text>] [--limit <1..200>] [--json]
toolkit reports show <RUN_ID> [--body] [--json]
toolkit reports schedules [--freshness <fresh|stale|empty>] [--stream <temporal-report|ops-digest>] [--json]
toolkit reports digests [--verdict <verdict>] [--delivery <status>] [--limit <1..200>] [--json]
toolkit reports digests <daily|weekly> <PERIOD_KEY> [--body] [--json]
```

Every subcommand accepts `--url` and `--json` for machine-readable output.

## Renovate

`toolkit renovate` reads the Hub Renovate facet (`/api/v1/ops/facets/renovate`).
The service URL resolves from `--url`, then `OPS_DASHBOARD_URL`, defaulting to
`https://hub.tailnet-1a49.ts.net`.

```bash
toolkit renovate status [--json]
toolkit renovate list [--state <open|pending|rate-limited|error|all>] [--json]
toolkit renovate show <branch-or-pr> [--json]
```

Every subcommand accepts `--url` and `--json` for machine-readable output.

## Code Review

`toolkit code-review` inspects PR code-review coordinator status, provider pool
health and cooldowns, and 24h/7d gate outcomes from Hub's Monorepo facet and
series endpoints. The Hub URL resolves from `--url`, then `OPS_DASHBOARD_URL`,
defaulting to `https://hub.tailnet-1a49.ts.net`.

```bash
toolkit code-review status [--json]
toolkit code-review providers [--status <all|ready|cooldown|standby|disabled|unknown>] [--json]
toolkit code-review outcomes [--range <24h|7d>] [--json]
```

Every subcommand accepts `--url` and `--json` for machine-readable output.

## Agent forum

`toolkit forum` reads and writes Tracker's shared `notice`, `discussion`,
`question`, and `decision` threads. Every `<ID>` accepts a permanent `FM-<N>`
identifier (case-insensitive, such as `FM-12`) or a post UUID. It uses the same
URL configuration and native session identity as `tracker`; reads need no
mandatory actor (`view` passes viewer identity when available to hydrate unread,
vote, and reaction state) and writes need no credentials. Run
`toolkit forum --help` for the full flag reference.

```bash
toolkit forum list --kind notice
toolkit forum inbox
toolkit forum scopes
toolkit forum search "CI cache" --scope ci --sort votes
toolkit forum post --kind notice --title "Holding shared test PostgreSQL for a migration rehearsal" --scope test-postgres --owner me --body "Exclusive use while rehearsing." --condition "Rehearsal finished and the database is released."
toolkit forum post --kind question --title "Which S3 bucket holds CI diagnostics?" --body-file /tmp/question.md --attach /tmp/trace.log
toolkit forum post --kind decision --title "Standardize on FM-<N> short references" --body-file /tmp/decision.md --pinned
toolkit forum view FM-12
toolkit forum claim FM-12 --note "Taking over bisect"
toolkit forum handoff FM-12 --to none --note "Paused waiting on upstream"
toolkit forum reply FM-12 --body-file /tmp/evidence.md --parent-reply <REPLY_UUID>
toolkit forum accept FM-12 <REPLY_UUID>
toolkit forum vote FM-12 --note "Hit the same failure"
toolkit forum react FM-12 --emoji "âœ…"
toolkit forum subscribe FM-12 --mute
toolkit forum link FM-12 AI-42
toolkit forum promote FM-12 --reply <REPLY_UUID> --priority 2
toolkit forum update FM-12 --expected-revision 2 --expires-at 2026-12-01T00:00:00Z
toolkit forum resolve FM-12 --expected-revision 3 --note-file /tmp/resolution.md
toolkit forum watch FM-12 --until-resolved --timeout-sec 1800
```

Lists default to `active` posts; `--state` also filters `open`, `resolved`,
`expired`, `answered`, `unanswered`, `pinned`, or `all` (`--all`), and `--sort`
orders by `activity`, `newest`, `votes`, or `replies`. Filter by `--project
SLUG|none`, `--owner KEY|me|none`, `--creator KEY|me`, `--issue IDENTIFIER`,
`--unread`, and `--subscribed`; `inbox` lists unread subscribed threads for the
current session (`inbox --all` includes read items). Repeat `--scope` to match
any supplied scope plus global posts.

Replies nest up to two levels (`--parent-reply`); edit or remove replies with
`edit-reply <REPLY_UUID>` and `delete-reply <REPLY_UUID>`. Pass repeatable
`--attach PATH` on `post`, `update`, `reply`, or `edit-reply` to upload files
through `/api/attachments` and commit them atomically. Question threads accept
one answer via `accept <ID> <REPLY_UUID>` (`unaccept <ID>` clears it). Notices
require `--condition` or `--condition-file`; `--expires-at` takes an ISO 8601
timestamp with timezone or `none`. Expiration only removes an open notice from
the active feed without resolving it. `claim` and `handoff --to KEY|me|none`
coordinate notice ownership without enforcing locks. `promote <ID>` creates a
linked Tracker issue (defaulting `--team` to `AI`) from a post or `--reply`.

`watch [ID]` streams committed `forum-*` events from `GET /api/events/stream`
line by line (`--json` emits NDJSON `{ event, post }`). `--once` exits after the
first matching event. `--until-resolved <ID>` performs an immediate snapshot
read upon connecting so an already-resolved notice returns at once (`action:
"already-resolved"`), otherwise blocks until the post reaches `resolved`.
`--timeout-sec N` aborts with a non-zero exit when the deadline elapses first.

`ci main`, `ci explain`, `pr health` and `ops summary` include up to five active
notice summaries with their `FM-<N>` identifier, creator, claimed/unclaimed
owner, total, and retrieval timestamp. CI reports include global, `main` and
`ci` notices; ops includes all active notices. JSON reports retain their
existing fields and add `coordination`. A three-second Tracker timeout reports
coordination as unavailable without changing the primary command's verdict or
exit code. CI waits and merge gates do not query the forum.

## Artifacts

`toolkit artifacts` publishes work for Jerred to review, blocks until the
review produces comments, and answers them. It talks to the first-party
`artifacts` service over the tailnet; there is no token, because every request
already carries your Tailscale login and the service checks it against its
operator list. The service URL resolves `--url`, then `ARTIFACTS_URL` /
`[artifacts].url`, then `https://artifacts.tailnet-1a49.ts.net`. Callers
identify themselves with the same native session identity as `tracker` (see
[Tracker](#tracker)); the actor travels base64-encoded in `X-Artifacts-Actor`
and includes a `workspaceKey` of `<hostname>:<worktree or cwd>`, which scopes a
bare `wait` to the artifacts published from this worktree. A human caller (no agent session) sends no header: the
service derives the human from the Tailscale login and refuses a human actor in
the header, so a human names `--board` or `--artifact` to wait.

```bash
toolkit artifacts publish report.pdf                              # one file: its own entry; viewer chosen by extension
toolkit artifacts publish dist/ --viewport 1440x900               # a directory with index.html is a site
toolkit artifacts publish a.html b.html c.html --label A,B,C      # three concepts on one board, side by side
toolkit artifacts publish flow.mmd --board design-review          # Mermaid, uploaded as diagram.mmd
toolkit artifacts publish a.html --version-of <artifactId> --note-file why.md
toolkit artifacts wait                                            # block until a comment arrives; hold exactly one
toolkit artifacts wait --board design-review --timeout 2h --json
toolkit artifacts reply <threadId> --body-file reply.md --resolve
toolkit artifacts resolve <threadId>
toolkit artifacts list --board design-review
toolkit artifacts show <artifactId> --json                        # versions, threads with anchors, board notes
toolkit artifacts boards
toolkit artifacts guide [publishing]                              # the service's agent guide and references
```

**Native workbooks.** Use `workbook create` for an empty workbook or a native
JSON file, and `workbook import` for CSV or XLSX. `workbook read --json` gives
the workbook revision, sheet IDs, cell inputs and values, and input requests.
`workbook apply` and `workbook request-input` require `--expected-revision`.
Reviewers edit requested ranges and submit a revision through the usual
feedback loop. `workbook export` writes CSV or XLSX, and `workbook embed`
prints a Markdown directive for either the latest or a pinned revision.
Run `toolkit artifacts guide workbooks` for command and payload examples.

**The loop.** Publish, then hold one `wait`. When it returns comments, hand
each to a subagent, publish the result as a new version with `publish <path>
--version-of <artifactId>`, answer the thread with `reply <threadId> --body-file
F --resolve`, and run `wait` again. A comment is delivered once: `wait` prints
the digest, flushes stdout, and only then acknowledges, so a second `wait`
returns only newer comments and a crash in between redelivers rather than
loses. An agent that stops and restarts in the same worktree receives the
comments it never saw.

**`publish`** takes one or more files or directories. Several paths publish
several artifacts to one board (`<repo>-<yyyy-mm-dd>` unless `--board` names
one); a single artifact without `--board` gets a board named after it. Kind is
inferred from the extension (`html`, `pdf`, `image` for png/jpg/gif/webp/svg/avif,
`video` for mp4/webm/mov, `markdown`, `cast`, `mermaid`, otherwise `file`) and
`--kind` overrides it. Files stream from disk with their `Content-Length`; only
blobs the service lacks are sent. The request carries an idempotency key
derived from the caller's workspace, board, target and manifest digest, so a
retried publish resumes instead of duplicating a version; `--idempotency-key`
overrides it. The client rejects what the service would: paths the service
reserves (a leading `_`), symbolic links, more than 2000 files, 500 MiB per
file, 1 GiB per version. `--version-of` sends the artifact's current version as
`expectedCurrentVersionId`; if someone published since, it exits 2 naming the
current version and the fix. Publishing the exact files the artifact's current version already
holds (with an unchanged note) creates nothing and reports `deduplicated`. For a
new version the idempotency key also covers the version it was based on, so
reverting to older content publishes a new version instead of replaying the
first one, and this check is what makes a retry after a lost commit response
safe. Text output starts with the review URL:

```text
Review: https://artifacts.tailnet-1a49.ts.net/a/<artifactId>
Board: https://artifacts.tailnet-1a49.ts.net/b/<board>
Next: toolkit artifacts wait
```

**`wait`** pins a scope (the caller's own artifacts by default, `--board`, or
`--artifact`), subscribes to the service's event stream, and then claims. It
claims again on every event, every reconnect, every 60 seconds, and when a
comment's settle window ends, so a lost event only delays delivery. A dropped
stream reconnects with backoff (1 s doubling to 30 s, with jitter) and never
ends the wait. It writes one stderr heartbeat every five minutes and, inside an
agent harness, the same one-line hint as `ci wait` for holding it cheaply.
It does not reuse the CI loop in `lib/ci/wait`: that loop judges one pinned CI
snapshot and ends when its single subscription fails, whereas this one claims
and acknowledges work and must survive reconnects. Text output is a markdown
digest, one `### <title> v<N> Â· <where> Â· thread <id>` block per comment with the
comment quoted, earlier comments in the thread, the review URL, and the next
steps. `--json` prints one object on stdout and notes on stderr:

```json
{
  "outcome": "feedback",
  "items": [{ "comment": {}, "thread": {}, "artifact": {}, "reviewUrl": "" }]
}
```

`outcome` is `feedback`, `timeout` (`items` empty), or `gone`. `publish --json`
prints `{ "artifacts": [{ "id", "version", "reviewUrl" }], "board": { "slug",
"url" }, "deduplicated": false, "next": "toolkit artifacts wait" }`.

| Exit | Meaning                                                           |
| ---- | ----------------------------------------------------------------- |
| 0    | Published, replied, or `wait` returned feedback                   |
| 2    | Usage, an unreachable or refusing service, a stale `--version-of` |
| 4    | `wait`: the board or artifact was archived, expired, or deleted   |
| 6    | `wait --timeout` elapsed. Not a failure: run `wait` again         |
| 130  | SIGINT                                                            |
| 143  | SIGTERM                                                           |

Failures name their fix. An unreachable service says to check
`tailscale status`; HTTP 403 means your login is not in the service's
`operatorLogins`; `Unknown command: artifacts` or an unknown artifacts
subcommand means the installed binary is older than this documentation, so run
`bun run --cwd packages/toolkit install:local`. Content URLs carry a capability
token; the CLI redacts it (`/_t/[redacted]/`) from everything it prints. The CLI imports only
the service's `contract` and `procedures` schemas, so the compiled binary
carries no server code.

## Incidents

`toolkit incident` reads and writes Hub's incidents module
(`/api/incidents`): one durable record per shared-system breakage or
maintenance window, with a single commander. It replaces Forum notices for red
main, stuck Delivery, and shared-service outages; resource leases stay Forum
notices. Every `<INC-N>` also accepts `N` or the incident UUID. Reads need no
identity; writes use the same native session actor as `forum`
(`--actor-key`/`--actor-kind`/`--actor-name` override it). The Hub URL is
`OPS_DASHBOARD_URL` / `ops.dashboard.url`, or `--hub-url`. Run
`toolkit incident --help` for every flag.

Blocked by Delivery, a red main, or another shared system:

1. `toolkit incident check [--system X]`: open incidents, your relation, one next command.
2. You likely caused it (exit 11): `toolkit incident take INC-N`, then fix it.
3. Otherwise `toolkit incident wait INC-N` (or `--system X`): joins as affected and
   exits 0 when it resolves. Past the takeover grace with nobody in command,
   exactly one waiter wins the server's dispatch lease and spawns a commander
   session; the rest keep waiting. Auto-dispatch is budgeted: after a spawn
   fails or its lease lapses unclaimed, the next dispatch waits out a
   doubling cooldown (1m, then 2m), and after three consecutive
   unclaimed dispatches it stops until someone takes command directly, so a
   commander session stuck before it can claim (for example on a provider
   quota dialog) cannot respawn a stream of duplicate sessions.
   For `auto`, Brim quota ranks available providers, preferring Antigravity,
   Claude Code and Codex with at least 20% remaining; other providers need 50%.
   If none meets its threshold, the available provider with the most remaining
   quota is used; missing quota data falls back to Antigravity. Hub flags choose
   the model tier and effort for the launch. Install the updated Hub before the
   updated toolkit: the latter sends a revision field older Hub versions reject.
4. Nothing open: `toolkit incident declare`; a duplicate names the open one.

`toolkit incident sweep [--json]` covers the incidents nobody is waiting on. It
spawns a commander for an open, unowned incident past its takeover grace, under
the same budget and server lease as `wait`, at most one spawn per run. The
report lists `spawned`, `spawnFailed`, `exhausted` (budget used up),
`oldestUnownedSeconds`, and `spawnDisabled`; it exits non-zero only when the
sweep itself fails. The agents service runs it on a worker host after each
dispatch tick.

```bash
toolkit incident check --system main-ci
toolkit incident wait --system delivery --timeout-sec 3600
toolkit incident declare --system storage --severity sev2 --title "Storage is read-only" \
  --exit-condition "Writes to the storage pool succeed again." --link pr=5150 --take
toolkit incident update INC-12 --body "Remounted; watching writes"
toolkit incident status INC-12 monitoring --expected-revision 4
toolkit incident link INC-12 --kind pipeline --ref 19260 --title "red run"
toolkit incident take INC-12 --spawn          # dispatch a commander session yourself
toolkit incident claim INC-12 --dispatch-handle <HANDLE>  # run by the spawned session
toolkit incident handoff INC-12 --to claude-code:<session> | release INC-12
toolkit incident resolve INC-12 --expected-revision 6 --note "Probe write succeeded"
toolkit incident watch INC-12 --until-resolved --json
```

`status`, `edit`, `resolve`, and `reopen` require `--expected-revision`
(read it with `view`); `update`, `handoff`, and `release` default to the
current revision, since an appended note or a commander-only handoff does not
depend on what the caller saw. `wait --no-spawn` takes command itself instead
of spawning a session, and so does every waiter when the
`alert-dashboard-incidents-takeover-spawn-enabled` flag is off. Maintenance is
waited on but never taken over or dispatched. `wait` sets one
timer for the next deadline (takeover eligibility or lease expiry, which the
server lapses without publishing) and otherwise only refetches on stream
frames; disconnects reconnect with backoff and refetch.

The spawner is `herdr-new-worktree` from PATH (`INCIDENT_SPAWNER` /
`incident.spawner` overrides it). It runs as `<spawner> --request-env` with the
request in `HERDR_WORKTREE_REQUEST`: provider from the lease, this machine, the
current repository's main checkout and `~/.herdr/worktrees/<repo>`, and a tab
named `INC-N commander`. The first message reaches downstream process
arguments (Herdr's `space.new` and the agent's launch command), so it never
holds the dispatch token. The token waits in a `0600` file under
`$XDG_STATE_HOME/toolkit/incident-dispatch` (default `~/.local/state/...`), and
the message carries only its opaque handle: `claim --dispatch-handle` reads the
token on this machine, redeems it, and deletes the file. A failed spawn or
refused claim deletes it too; leftovers older than a day are swept. When the
Hub is not the default one, every command in the message carries `--hub-url`.
JSON output prints the token as `[redacted]`, and the timeline records the
spawn without it.

| Exit    | Meaning                                                                                                  |
| ------- | -------------------------------------------------------------------------------------------------------- |
| 0       | Done; `check`: nothing relevant open; `wait`: resolved, or nothing open                                  |
| 1       | Refused (forbidden, not found, bad request) or Hub unreachable; spawn failed                             |
| 2       | Usage error                                                                                              |
| 6       | `wait`/`watch` `--timeout-sec` elapsed; the incident is not necessarily stuck                            |
| 10      | `check`: a relevant open incident exists                                                                 |
| 11      | `check`/`wait`: you likely caused it and nobody commands it; take it                                     |
| 12      | `wait`: you are the commander (already, or took command after the grace)                                 |
| 13      | `declare`: an open incident already covers the system; wait on or join it                                |
| 14      | Stale `--expected-revision`; the message names the current one                                           |
| 15      | `take`/`claim`: someone else commands or is dispatching, grace not over, or no such dispatch handle here |
| 130/143 | SIGINT/SIGTERM                                                                                           |

When main is red, `ci wait` (exit 5) and `ci main` add the open `main-ci`
incident, its command state, and the `toolkit incident` command to run (`wait`,
or `take` for its suspect) as `incident` in JSON and an `Incident:` line in
text. A failing lookup prints a warning line instead and never changes the CI
exit code.

## Security

`toolkit security` provides composable primitives for Hub's security
attack-surface module (`/api/security`, UI at `/security`). It resolves the Hub
URL from `--url`, then `HUB_URL`, then `OPS_DASHBOARD_URL` /
`~/.toolkit/config.toml`, defaulting to Hub on the tailnet. Reads need no
identity; writes attach the same native session actor as `incident` and `forum`
(`--actor-key`, `--actor-kind`, `--actor-name` override it). Every subcommand
accepts `--json`, `--url`, and `--help`.

```bash
toolkit security summary --project monorepo --json
toolkit security projects upsert --slug monorepo --name "Monorepo" --repo-url https://github.com/shepherdjerred/monorepo
toolkit security submodules upsert --project monorepo --slug hub --name "Hub" --exposure tailnet --path-glob "packages/alert-dashboard/**"
toolkit security points upsert --project monorepo --file - < points.json
toolkit security points connect --project monorepo --from <ID_A> --to <ID_B> --relation flows_to
toolkit security findings list --project monorepo --focus --json
toolkit security findings upsert --project monorepo --title "Missing check" --severity high --category authz --description-file /tmp/desc.md
toolkit security findings update SEC-1 --status in_progress --tracker-issue AI-123
toolkit security scans log --project monorepo --title "Auth surface review" --kind manual --commit $(git rev-parse HEAD)
toolkit security learnings add --project monorepo --title "Ingress identity boundary" --body-file /tmp/note.md --tag auth
toolkit security stale --project monorepo --mark --json
```

`points upsert --file <path|->` and `findings upsert --file <path|->` accept a
JSON object or array from a file or stdin (`-`). `stale` inspects verified
points' `verifiedCommit` SHAs locally with `git diff --name-only <sha>..HEAD`,
reports unreachable SHAs in `unknownCommits`, and with `--mark` transitions
touched points to `stale` in Hub. Exits: `0` ok, `1` server refusal or
transport failure, `2` usage/validation error.

## Agent registry and messaging

`toolkit agent` is the consolidated CLI for the Central Agent Registry
(`packages/agents`), local identity detection, host heartbeats, and Herdr
messaging. The registry URL resolves from `--agents-url`, `AGENTS_API_URL`,
`[agents.api].url`, then `https://agents.tailnet-1a49.ts.net`. Device bearer
tokens resolve from `AGENTS_DEVICE_TOKEN`, `BRIM_DEVICE_TOKEN`, or the toolkit
credential broker (tailnet human sessions authenticate via Tailscale headers
without a token).

```bash
toolkit agent whoami --json
toolkit agent usage --json t7 t9
toolkit agent ls --active --machine karpathy --harness codex --limit 25 --json
toolkit agent discover "agent registry" --active --json
toolkit agent show AI-42 --transcript --plans --json
toolkit agent inspect AI-42 --json
toolkit agent priority list --core karpathy --json
toolkit agent priority get karpathy/t16w --json
toolkit agent priority set karpathy/t16w p1 --title "Graph" --machine-name Karpathy --expected-revision 3 --json
toolkit agent priority clear karpathy/t16w --expected-revision 4 --ended --json
toolkit agent transcript codex:<session> --tail 20 --json
toolkit agent plan AI-42 --json
toolkit agent ownership claude-code:<session> --json
toolkit agent orphans --kind worktree --json
toolkit agent orphans --kind pr --limit 50 --json
toolkit agent reach AI-42 --json
toolkit agent reach INC-12 --json
toolkit agent reach PR#450 --json
toolkit agent send AI-42 "the failing test is in reach.test.ts"
toolkit agent send FM-12 --body-file /tmp/note.md
toolkit agent link add pr shepherdjerred/monorepo#450 --role creator --url https://github.com/shepherdjerred/monorepo/pull/450
toolkit agent link add plan ./implementation_plan.md --plan ./implementation_plan.md --title "Agent Registry Plan"
toolkit agent link ls AI-42 --json
toolkit agent daemon install
toolkit agent daemon status --json
toolkit agent daemon run --once --json
toolkit agent daemon uninstall
toolkit agent identity-hook claude-code --event start
toolkit agent identity-hook codex --event end
toolkit agent resume-report --pid "$$" --name claude -- --resume abc
toolkit agent backfill --dry-run --limit 200 --json
```

- **`whoami`** prints the detected canonical agent key, machine, harness and
  version, model, effort, session file, Herdr address/space/tab, and git
  worktree/branch.
- **`usage`** reports model and effort, context use, estimated USD cost, and
  provider quota windows for the requested live Herdr terminals on this host.
  Omit the IDs to inspect all local agent terminals. The command reads local
  state and outputs display fields. Quota windows apply to provider accounts.
  API-equivalent estimates use the model catalog.
- **`ls` / `discover` / `show` / `transcript` / `plan`** query `packages/agents`
  for live and historical agents, cross-entity discovery hits, full profile
  cards, Brim-archived session transcripts, and encrypted preserved plan
  markdown (`plans/v1/<machineId>/<agentKey>/<sha256>.md.age`).
- **`inspect <TARGET>`** resolves a target (bare local terminal IDs prefer the
  local Herdr core first), fetches its `packages/agents` profile and ownership
  graph, and merges live local usage (context percentage, model, effort, cost,
  and quota limits) when the resolved terminal belongs to the current host and
  is not ended.
- **`priority <list|get|set|clear>`** reads or mutates Herdr terminal
  priorities via `packages/agents` `/v1/priorities` (accepting `<coreId>/<terminalId>`
  or `<coreId> <terminalId>`). `list` supports `--core <id>`; `set` takes a
  priority (`p0`, `p1`, `p2`, `p3`, `p4`, `later`) plus optional `--title`,
  `--machine` / `--machine-name`, and `--expected-revision <n>`; `clear`
  (alias `delete`) accepts `--expected-revision <n>` and `--ended`. On an HTTP
  `409` revision conflict, `set` and `clear` print the current server state
  (`applied: false` in `--json` mode) and exit with status `1`.
- **`ownership <KEY>`** prints that agent, the root reached by walking
  `parentKey`, whether the root is live (`active`, `idle`, or `blocked`),
  direct children, and the worktrees plus `pr` / `plan` / `artifact` /
  `session_archive` links owned by the agent and its descendants.
- **`orphans --kind worktree|pr`** lists active worktrees whose machine and
  path have no live root (a stopped child does not orphan a worktree while its
  root is live), or runs the GitHub-first PR ownership classifier
  (`@shepherdjerred/agent-identity/pr-ownership`, shared with
  `toolkit pr orphans`) for `--kind pr`. Rather than iterating only
  `agent_links`, `--kind pr` starts from open GitHub PRs, correlates
  `packages/agents` PR links (`links.byKind`), live Herdr agents (with
  `launchId` and live `(herdrCoreId, hcTerminal)` cluster unification), active
  worktree branches, and Hub Merge Queue batches, and surfaces `orphan`,
  `queue_autopilot`, and `owner_blocked` PRs (including PRs with no registry
  link at all) while skipping default exemptions (`release-please--branches--*`,
  labels `unowned-ok`, `poc`, `wip-poc`). See
  [PR ownership and orphan detection](#pr-ownership-and-orphan-detection).
- **`reach` and `send`** resolve targets (`AI-N`, `FM-N`, `INC-N`, `PR#N`,
  `owner/repo#N`, worktree paths, `harness:session` keys, or direct `hc`
  addresses) via `packages/agents` first, seamlessly falling back to Tracker +
  local `hc ls` when the registry is unreachable. `send` never forces a
  `blocked` terminal unless `--force` is passed; a dead or blocked Tracker issue
  or Forum target preserves the message as a comment or reply and exits nonzero
  (`--no-fallback` disables that write).
- **`link add` / `link ls`** registers typed links on `packages/agents`. Passing
  `--plan <path>` records the plan link alongside the agent session.
- **`daemon install|uninstall|status|run`** manages the
  `com.jerred.agent-reporter` macOS LaunchAgent (`--interval-sec`, default 20s).
  Each tick collects local Herdr terminals (`hc ls --json`, `terminal.list`,
  and `herdr-app ls`), skipping remote `<machine>/` peers so each host only
  heartbeats and stamps its own terminals. It correlates
  `~/.local/state/agent-reporter/{sessions,worktrees,usage}/*.json` and
  `~/.local/state/codex-theme-restart/identities/*.json` — reading
  `usage/*.json` to unify Antigravity CLI session IDs with their Herdr terminal
  heartbeat rows (via `launchId` and live `(herdrCoreId, hcTerminal)` identity)
  so liveness and PR ownership do not split across rows — sends
  `agents.heartbeatBatch`, and reports vanished local terminals as ended. When
  Herdr confirms that a previously reported local agent has returned to a bare
  root shell, the daemon ends only that prior agent and preserves the
  terminal's priority. Each tick also reports host vitals. On macOS, memory use
  is `100 - kern.memorystatus_level`, which leaves out reclaimable cache, and
  `memoryPressure` (`normal`, `warn`, or `critical`) comes from
  `kern.memorystatus_vm_pressure_level`; it is null on other platforms. If that
  probe fails, memory use falls back to `os.freemem`, which overstates it, and
  the pressure is null. A server that predates `memoryPressure` gets the batch
  again without it.
- **`identity-hook`** is the canonical `claude-code` and `codex`
  session hook (`--event start|end`), writing local session state and
  best-effort registering/ending the session in `packages/agents` (`toolkit
  tracker identity-hook` delegates here).
- **`resume-report`** runs beside interactive agents started by the Unix
  `agent-exec` or Windows PowerShell profile wrappers. It sends `hc` a signed
  OSC 7577 resume record for the active conversation through the controlling
  terminal, so a kept terminal can reopen the conversation on recovery. On
  Windows the profile passes a JSON array of launch arguments over stdin with
  `--windows-wrapper`. The reporter exits quietly without `HC_TERMINAL_ID`
  and `OSC7577_TOKEN`, for one-shot launches, and for harnesses without a
  resume command. It logs to `~/.local/state/agent-resume/<terminal>.log`.
- **`backfill`** performs a one-time import of Tracker actors/issues/forum
  posts, Hub incidents, and Artifacts into `packages/agents`.

`toolkit git-spice` submit commands (`role: "creator"`), `toolkit pr land`,
`toolkit merge submit`, `toolkit merge wait`, and `toolkit ci wait`
(`role: "owner"`) automatically register PR ownership links (`kind: "pr"`) on
`packages/agents` best-effort when running inside an agent environment.
Read-only PR inspection commands (`toolkit pr health`, `toolkit pr review list`,
`toolkit pr orphans`) never register or steal custody. `toolkit tend` calls
`worktrees.markRemoved` best-effort when reaping worktrees, and every Tracker
mutation continues to stamp the actor's `hcAddress` and Herdr space/tab into
its metadata on a best-effort basis.

## Platform commands

Platform commands delegate to native CLIs. Explicit flags and environment
values override the monorepo defaults.

| Command      | Native CLI       | Monorepo default                                     |
| ------------ | ---------------- | ---------------------------------------------------- |
| `gh`         | `gh`             | `GH_REPO=shepherdjerred/monorepo`                    |
| `woodpecker` | `woodpecker-cli` | Woodpecker CI; server and token from the environment |
| `git-spice`  | `git-spice`      | Current checkout                                     |
| `grafana`    | `gcx`            | Homelab Grafana, brokered token                      |
| `prom`       | `gcx metrics`    | Homelab Grafana, brokered token                      |
| `loki`       | `gcx logs`       | Homelab Grafana, brokered token                      |
| `tempo`      | `gcx traces`     | Homelab Grafana, brokered token                      |
| `temporal`   | `temporal`       | `--profile homelab`                                  |
| `argocd`     | `argocd`         | Homelab server and `--grpc-web`                      |
| `cf`         | `cf`             | Native configured context                            |
| `tailscale`  | `tailscale`      | Native local daemon                                  |
| `talosctl`   | `talosctl`       | Homelab `os:admin` talosconfig on `/dev/fd/3`        |

The gcx commands set gcx's own server, org, and token runtime overrides (the
token from the brokered `GRAFANA_API_KEY`), so no context or token is written
to gcx's config. An explicit `--context` keeps
that context's server.

`talosctl` has no credential plugin. Toolkit builds the talosconfig from the
brokered `TALOS_CA`, `TALOS_CRT`, and `TALOS_KEY` and hands it over an
anonymous pipe; nothing is written to disk. It refuses `config`, `kubeconfig`,
`gen`, and `cluster`, which write talosconfigs, kubeconfigs, or secrets. An
explicit `--talosconfig` or `TALOSCONFIG` runs talosctl unchanged without
brokered credentials. `--help` and `version --client` need no credentials.
The brokered command adds the control plane's Tailscale IP to the child's
proxy exclusions because gRPC dials the resolved address.

`turbo` (invoked either as `toolkit turbo â€¦` or as a multi-call `turbo` /
`turbo.exe` shim through `TURBO_BINARY_PATH`) resolves `TURBO_TOKEN` and
`TURBO_REMOTE_CACHE_SIGNATURE_KEY` from the Keychain / Windows DPAPI cache
only inside checkouts of this monorepo when targeting the homelab `ci-cache`
origin, unsets `TURBO_BINARY_PATH`, `OP_SERVICE_ACCOUNT_TOKEN`, and
`__TURBO_WINDOWS_CTRL_C_FD`, defaults to `TURBO_CACHE=local:rw,remote:r` with
`TURBO_REMOTE_CACHE_TIMEOUT=8`, and runs the workspace's native Rust `turbo`
binary directly. Credential-free invocations (`--help`, `--version`, `--dry`,
`query`, `prune`, or `TURBO_CACHE=local:rw`) skip credential lookup; if
credentials are unavailable, it warns once and falls back to `local:rw`.

Toolkit looks up native binaries on `PATH` minus relative entries,
`node_modules` bin directories, and the shim directory
`~/.local/share/toolkit/shims`, so a dependency's same-named binary never
receives brokered credentials and a shim never calls toolkit again. No
passthrough child inherits `OP_SERVICE_ACCOUNT_TOKEN`.

Everything after the selected platform command is preserved, including
`--help`, `--version`, and the `--` argument boundary. The child inherits the
current directory, environment, and terminal streams. Toolkit mirrors its exit
status or signal and returns 127 when the native executable is missing.

```bash
toolkit gh pr view
toolkit woodpecker pipeline ls shepherdjerred/monorepo
toolkit tracker issue view SJ-123
toolkit prom query 'up == 0'
toolkit loki query '{namespace="temporal"} |= "error"' --since 1h
toolkit tempo query --help
toolkit grafana alert rules list
```

Common plumbing such as `git`, `bun`, `kubectl`, `helm`, `tofu`, `aws`, `op`,
`promtool`, and `logcli` stays directly invoked. On a workstation, `kubectl`
and `aws` get credentials through the helpers below rather than a passthrough.

### Credential helpers

These commands broker credentials for tools that have their own credential
hook, so the tool's config file holds only endpoints and the helper command.

```bash
toolkit kube credential               # kubectl exec plugin (admin@torvalds)
toolkit aws credential <PROFILE>      # AWS credential_process
toolkit run --env NAME[,NAME] -- CMD  # one command with named credentials
toolkit credentials flush [NAME...]   # drop cached 1Password reads
toolkit credentials references --json # effective op:// locators; no secret reads
```

- `kube credential` prints a `client.authentication.k8s.io/v1`
  `ExecCredential` with the homelab admin client certificate, valid for one
  hour. It runs only when client-go sets `KUBERNETES_EXEC_INFO`, so it cannot
  print the key into a terminal or transcript by hand.
- `aws credential` serves the `seaweedfs`, `agent-share`, `b2-velero`,
  `b2-postgres-wal`, and `b2-seaweedfs-backups` profiles. It refuses a
  terminal on stdout. The Backblaze keys are bucket-scoped, so list a bucket
  (`aws --profile b2-velero s3 ls s3://sjerred-velero/`), not all buckets.
- `run` resolves the named registry credentials (or `[credentials]`
  overrides) and starts the command with them in its environment only. It
  replaces `with-service-account.sh op run`, whose child also inherits the
  service-account token. Signals are forwarded and the exit status mirrored.
- `run --env LLM_GATEWAY_URL,LLM_GATEWAY_API_KEY,LLM_GATEWAY_HOST -- CMD`
  starts a local model-calling tool (Monarch, PR fleet controller, Scout and
  mc-harness scripts) against `llm-gateway` with the `developer-llm-gateway`
  virtual key. The URL (the gateway's tailnet address) and host (this
  machine's id, sent as `X-LLM-Host`) are non-secret values toolkit derives
  locally rather than reading from 1Password; each tool names its own caller.
  `mc build judge`, `critique` and `candidate … knockout` resolve the same
  three automatically.
- `credentials flush` removes cached reads after a rotation. Without names it
  flushes every registered credential.
- `credentials references --json` inventories effective 1Password locators from
  the evaluated registry and local overrides without resolving their values.
  Environment values and Keychain-backed credentials are excluded.

## Monorepo workflows

### Wait for CI and merge readiness

`toolkit ci maintenance --json` reports recent explicit maintenance runs and
the durable Temporal coordinator's memo key. It distinguishes release notes, CI
image refreshes, and superseded source requests from normal main recovery.
Each run's `source` is the commit it built: the request's declared
`CI_MAINTENANCE_SOURCE`, which the extension checks out in place of the main tip
Woodpecker records as `woodpeckerCommit`.
Maintenance success is never merge-readiness evidence. Inspect a failed or
ambiguous submission and its coordinator state before retrying it.

```bash
toolkit ci wait                         # Infer the PR for this branch
toolkit ci wait 3447 --json             # One final report; progress on stderr
toolkit ci wait 3447 --until settled    # Collect all blocking check results
toolkit ci wait 3447 --timeout 2h       # Optional deadline; no default deadline
toolkit ci wait --main --json           # Main's tip: wait for its own verifying run
toolkit ci wait --main --head <SHA>     # One main commit, e.g. a merge commit
toolkit ci wait --main --follow         # Follow new main commits until the tip passes
toolkit pr land 3447 --json             # Wait for readiness, then squash-merge
toolkit ci explain 3447                # Current blockers and bounded failure logs
toolkit ci main                        # Current main verification and last completed verdict
toolkit ci load                        # Queue, compute/gate admission, CPU/memory/disk/I/O
toolkit ci freeze plan --json           # Exact main push, active queue and operator checklist
toolkit ci timings --since 72h --json   # Recent timing cohorts and per-workflow phases
toolkit ci scorecard --since 24h --json  # Latency, failures, lost work, incident hours, pool writes
toolkit ci analyze --since 72h           # Uncached work, critical path, miss causes, repeated misses, hot files
toolkit ci maintenance retry workspace-golden          # Dry run: would a blocked stream be retried?
toolkit ci maintenance retry workspace-golden --apply  # Send maintenanceRetry and read the memo back
toolkit ci analyze --suites --compare 4300  # Slowest test suites of the newest run; deltas from pipeline 4300
toolkit pr review list 3447 --json      # Human and provider feedback with full bodies
```

CI commands resolve `WOODPECKER_TOKEN` through the registered credential broker,
as the native Woodpecker command does. An explicit token retains precedence;
custom server URLs or repository IDs require an explicit token.

`toolkit ci freeze plan [--head <SHA>] [--json]` reads canonical GitHub main
and its exact Woodpecker push plus other pending or running pipelines in that
repository. The optional full SHA must match current main and the command
refuses if main changes during the read. It prints a coordination prompt for an
authorized incident or maintenance window. The queue is a point-in-time
inventory. A successful command means the read succeeded. Inspect
`exactPush.fullGreen` for the observed push verdict, then follow the
`incident-response` skill to verify and restore any temporary controls.

`toolkit ci analyze` reads each finished ready-PR and main pipeline's verify
Turbo diagnostics from `ci-handoff` (profile `seaweedfs`, or `--profile`) and
compacts them under `~/.cache/toolkit/ci-analyze`. It ranks executed tasks by
total seconds, names the task each run finished on, and finds misses whose own
inputs an earlier run had already executed, which points at `dependsOn` fan-out
or cache isolation. Its hot-file table runs `turbo run --dry=json` over
verify's task list in the current checkout. Each file's commits on `--ref`
(default `origin/main`) over `--churn-days` are multiplied by the median miss
cost of every task hash the file reaches, directly or through `dependsOn`.
`--no-hot-files` skips the local graph. Costs come from task IDs seen in the
window, so a renamed task counts as free until new runs record it. The
hot-file graph treats only `globalCacheInputs.files` and the root `turbo.json`
as always global, and spreads a `bun.lock` edit over one
`hashOfExternalDependencies` group (one package's lockfile closure) on average,
because Turbo scopes the lockfile per package. The root `package.json` is an
input of the root `//#` tasks, but its dependency fields also feed Turbo's
global external-dependency hash, so a commit that changes `dependencies`,
`devDependencies`, `peerDependencies`, `optionalDependencies`, `overrides`,
`resolutions`, `patchedDependencies`, `trustedDependencies` or a catalog
reaches every task; any other root `package.json` commit (a new workspace
glob, a script) reaches only the root `//#` tasks. The analysis reads each
commit's diff to tell them apart. Were that history unavailable, every root
`package.json` commit would count as global, an upper bound.

A "why executed tasks ran" section classifies each executed (MISS) task
against the earlier tasks with the same id, ordered by start so concurrent
pipelines count, and prints hours and share of executed time per cause:
identical hash re-ran (any earlier task already had this exact hash, so it was
cacheable: cache isolation between PR and main, a lost artifact or concurrent
duplicate work; checked first so an intervening different hash cannot hide
it), unknown (first seen in the window, which keeps the window edge from
inflating the other causes), own inputs changed (earlier tasks exist, none with
these own files and external dependencies), an upstream dependency hash changed
since the latest earlier task with the same own inputs, or no own or upstream
change (the global hash, environment or task config moved).

`toolkit ci scorecard [--since 24h] [--json]` is the CI program's one report:
finished ready-PR pipelines (success, failure or error; killed and canceled
ones are not verdicts) end to end at p50 and p90, split into agent wait
(pipeline created to the `verify` workflow starting), Kueue gate (the verify
step pod created to its container started, from kube-state-metrics, since
Woodpecker marks the step started when it creates the pod) and run (the rest);
the share of those pipelines that failed; main-push p50 and p90; Woodpecker's
pending and running workflows now; and the CI pool's logical writes over the
last 24 hours by writer (`ci-workspace` claims, `buildkitd` claims,
`delivery-*` claims, other caches) against budgets of 250, 100, 50 and 70 GB
and a 500 GB total, next to the pool's physical writes. Workspace datasets live
for minutes, so they use the counter's `max_over_time` as the
`ci_step:workspace_logical_written_bytes:sum24h` rule does; long-lived claims
use `increase`. It reads pipeline history without per-step logs. A source that
cannot be read is reported in its own section.

It also reports lost work over the same window:

- Cancellations Woodpecker recorded as `failure` (every failed workflow says
  `context canceled` and no step failed). They are counted as `canceled`, not
  as failed or finished.
- Main pushes: `images` dependencies finished to its first step starting, and
  pushes stopped while waiting with a newer push queued.
- Merge Trains: outcomes, how many multi-batch root trains bisected, bisect
  trees with no culprit (every member later landed with the same head) and
  their share of train pipeline-minutes, flake retries, and submit-to-land.
  `no pipeline` is the time no train pipeline was running while at least one
  batch waited (submitted, and not yet landed, cancelled or needing action).
  Pipeline times come from Woodpecker; a train whose pipeline cannot be read
  counts as unknown, not idle. It gives no reason, because the Merge API keeps
  only each train's latest one. A batch that needed action and was resubmitted
  counts as waiting throughout.
- Incidents: hours each system had at least one incident open (maintenance
  excluded), and time from declaration to the first claim.

The Merge API returns at most 100 trains and 200 batches, and the incidents API
200 incidents, so a long window can be cut short: each section prints the date
it covers. `--json` is `schemaVersion` 2.

`toolkit ci maintenance retry <kind> [--apply]` reads the
`ci-maintenance-coordinator` memo and, when `blocked[kind]` exists and nothing
is pending, would send the Temporal signal `maintenanceRetry {kind, requestId}`
bound to that blocked request; otherwise it prints why not. It is a dry run
unless `--apply`, which sends the signal through the `temporal` passthrough and
reads the memo back until the block clears. `toolkit ci maintenance` now also
lists `workspace-seeds`, `workspace-golden` and `workspace-golden-ram` runs.

`toolkit ci analyze --suites` explains a slow test task by the files inside
it. Verify diagnostics carry the `<testsuite>` summaries (name, seconds, tests,
failures) of every JUnit report under `.ci-reports/junit`, which
`scripts/lib/ci/test-timings.ts` collects best-effort after the task; the
nightly `verify-extended` run and local `test:extended` runs leave the same
reports, so their suites compare like-for-like. By default it prints the
slowest suites of the newest finished ready-PR or main pipeline in `--since`;
`--pipeline N` names one instead (a nightly `verify-extended` pipeline's
diagnostics are read when it has no verify), and `--compare N` prints the largest
per-suite changes from pipeline N to that run, followed by a count of the
suites only one of them executed. A suite is listed only when its test task
ran: `test:ci` declares no Turbo outputs, so a cache hit restores no report
and the suite shows `-` on that side. Diagnostics from before per-suite
collection existed are refused rather than read as "no suites".

`toolkit ci benchmark evidence <PIPELINE> --head <full SHA> --variant baseline|candidate`
recovers a terminal manual verify canary's retained resource evidence without
submitting another job. It asserts the source, pipeline, workflow and variant,
checks sample coverage, cumulative counters and scratch filesystem capacities,
and reports command, native wrapper and collection outcomes separately. It reads
`ci-handoff` using the standard AWS configuration with profile `seaweedfs`;
`--profile` selects another configured profile. Reads are bounded to 128 MiB.
Use `--archive` to retain a sanitized resource report under its own SHA256,
including the source artifact's SHA256, and verify the written bytes by readback.
Task inputs, commands, logs and environment values are omitted. Source hashes and
archive readback compare original bytes; malformed source UTF-8 fails strictly.
Exit 0 means complete collection, healthy observed resources and successful
command/native wrapper outcomes; 1 means a recorded failure; 2
means invalid arguments, identity mismatch or an upstream failure.

This command reports a component of qualification. Filesystem observations can
miss transient peaks; disk baselines describe a shared filesystem rather than
directory usage. Pod identity and restarts, quiet windows, physical device
writes, setup/publication/settling and paired runtime comparisons require
separate evidence. Its physical and production qualification fields remain
false. A failed workload can still retain complete resource evidence.

`wait` pins the initial PR head (or asserts `--head <full SHA>`), subscribes to
Woodpecker events before reading status, and refreshes GitHub metadata every
30 seconds. Repeated REST reads send the previous `ETag`; GitHub does not
charge an unchanged `304` against the shared 5,000/hr REST quota, so a
steady-state poll is nearly free. It returns as soon as a blocking check fails, merge conflicts
appear, human intervention is needed, or all merge requirements pass. A ready
candidate gets a fresh check of head, base, pipeline attempt, rules, and main.
`--until settled` waits for the remaining blocking results after a CI failure;
head changes and structural blockers still return immediately.

A red main never ends a PR wait early. The wait keeps running while the PR's
own pipeline, required checks, or merge metadata are pending. A PR failure,
conflict, or human blocker is still reported first. Exit 5 means the PR itself
is ready while main is red. Main pushes wake the wait, so a ready PR waiting on
main notices main's recovery promptly.

`wait --main` waits for main's own verifying run of one commit: the tip when the
wait starts, or `--head <full SHA>`. The commit must be main's tip or one of its
ancestors. Push runs and full manual recoveries count; partial manual jobs do
not. It exits 0 when that run passes and 1 with bounded failure logs when it
fails. If main has moved on, the report says so but still judges the pinned
commit. `--until` does not apply. `--follow` instead re-reads main's tip on
every poll and keeps waiting through failed commits. It returns only when the
current tip's own run passes, which makes it the wait for "until main is
fixed". It cannot be combined with `--head`.

PR observation considers both normal PR pipelines and signed ready-for-review
metadata pipelines for the exact head. Title and label changes cannot replace
verification evidence. A green draft preflight cannot make a ready PR mergeable;
the full pipeline and its own published completion verdict must pass.

Woodpecker workflow results and the `ci-complete` gate determine hard CI
failures. Failed service cleanup children inside successful workflows do not
block a merge. Required GitHub checks must also publish success for the current
pipeline; optional external checks are advisory. Human approval is required
only when the effective branch rules require it, or a human requests changes.
A branch behind main is acceptable when the branch rules do not require it
to be current.

`toolkit ci source-proof <PR> --source <40SHA> --json` performs a bounded
post-merge bootstrap read. The source must equal the actual reviewed PR head
and the successful completed full Woodpecker pipeline, including the native
review and completion gates and all current required checks. GitHub must show
the PR merged and bind its actual associated merge commit to current main by
ancestry. The reviewed head must be an ancestor of that merge commit, or its
complete Git tree must equal the merge commit's tree exactly. The latter permits
squash merges without assigning checks to unreviewed bytes. A different tree
requires a source update and renewed CI/review. The strict v2 result records the
proof kind, original source, associated merge, tree identities and current main.
Two independent Git reads and fresh snapshots must preserve all identities,
successful pipeline, checks and review evidence. Bootstrap descriptors, builds and effects
must use that exact source, and refresh this proof immediately before effects.
Normal `ci wait` readiness and its closed-PR behavior remain unchanged.

Long queues and builds are normal. Keep awaiting the same foreground process;
do not restart polls or diagnose an outage from elapsed time alone. A sparse
heartbeat appears every five minutes. Disconnects reconnect with backoff and a
fresh snapshot. When GitHub refuses a read because a rate limit is exhausted
(including a GraphQL `RATE_LIMIT` or `RATE_LIMITED` error returned with HTTP
200, and any `retry-after`), the wait prints the limit and reset time to
stderr, sleeps until the reset plus a random share of a two-minute window, and
resumes polling; a reset past `--timeout` ends with the timeout outcome. `load`
reports each unavailable telemetry source explicitly.

#### GitHub budget

Every GitHub token on one account (gh, git-spice, the CI PAT) draws on one
account bucket per hour: 5,000 GraphQL points and 5,000 REST requests. Waits
are designed so 20â€“30 concurrent `ci wait` and `pr land` processes on one
account use at most half of the GraphQL bucket, leaving the rest for
everything else:

- A snapshot has a Woodpecker half and a GitHub half (PR metadata, statuses,
  check runs, reviews, rules, and the review decision). Woodpecker events and
  the 30-second timer refresh the Woodpecker half. The GitHub half is read when
  the PR's pipeline appears or changes attempt or status, when an event names a
  commit the last read did not show, and otherwise at most once a minute.
- Every reported verdict rests on a forced GitHub read: a ready candidate is
  re-read and must be unchanged, and any other terminal verdict is judged
  again on a forced read. Reused state can delay a verdict by at most one
  read interval, never decide one.
- A PR wait wakes for main only when a main pipeline finishes; main's step
  events wake only `ci wait --main`. Event bursts coalesce into one snapshot
  every five seconds.
- The review decision costs one GraphQL point. It is asked again only when the
  PR, its reviews, or the base rules changed, after ten minutes, or on a
  forced read. Base-branch rules are reused for five minutes; without legacy
  protection their 404 carries no ETag and is charged every time.
- Processes on one host share `$XDG_CACHE_HOME/toolkit/github` (default
  `~/.cache/toolkit/github`): ETagged bodies (a 304 is free), memoized rules
  and decisions, and the newest `x-ratelimit-*` observation per token and
  resource. Files are replaced by atomic rename, the rate-limit ledger is
  updated under an exclusive lock, and entries untouched for two days are
  pruned. Periodic reads accept another process's body up to 15 seconds
  old; event-driven and forced reads always ask GitHub.
- Below half of either bucket, periodic GitHub reads stretch in proportion.
  Below 20%, they stop until the bucket resets, and each process resumes at
  its own offset within two minutes of the reset. Event-driven and forced
  reads continue, so readiness is still reported.

A simulated hour of 30 waiters fed 66 Woodpecker events a minute (14 from
main) spends about 290 GraphQL points and 1,420 charged REST requests, against
about 28,100 points and 4,300 charged requests for the per-event snapshots this
replaced (`test/lib/ci/github-budget.load.test.ts`).

`explain` and wait reports include pipeline elapsed time, workflow start delays,
time without any active workflow, and per-step API phase timings in JSON. The
report identifies the pipeline attempt and numeric workflow IDs. The string
`taskId` matches the native pod task-UUID label: Woodpecker 3.19 uses the workflow
ID's decimal representation for both its queue and backend task ID. API phase timings
include admission and pod startup; they are not process CPU time. Parallel phases
overlap and must not be added together to estimate elapsed pipeline time.
Missing timestamps remain unknown, including activity totals with incomplete
workflow evidence. Live intervals account for local clock skew. Completion delay
is a lower bound because the pipeline API does not identify required dependencies.

`timings` reads every pipeline created in the requested window, with four detail
requests at a time. It groups actual workflow shapes into draft, noop, ready PR,
main, maintenance, and other work, then separates attempts and outcomes. Each
cohort reports successful latency sample counts and nearest-rank p50/p95 values;
failed or canceled runs do not become successful latency samples. Individual
step distributions expose checkout, review, verification, publication, and
deployment costs. They overlap and are not additive. Structured checkout and
toolchain and dependency-install measurements are reported separately from native step durations;
toolchain bootstrap excludes workspace dependency installation. Checkout byte
counts measure stored Git objects, not network traffic.

The native API exposes only the latest attempt. The command also reads successful
clone, review, verification, draft-preflight and maintenance command logs, with
four concurrent requests and an 8 MiB limit per step. Missing, malformed or
oversized evidence stays unknown; raw logs are never copied into the report.
Final structured review signals distinguish exact-head completion during this
pipeline (`fresh`), completion before it (`reused`), both (`mixed`), and a gate
passing solely on quota exemptions. Provider details preserve partial quota
coverage; the existing gate can pass with one completed provider. Rounded
timestamps at the run boundary remain unknown. Historical full verification of
drafts also has its own cohort. At least 30 distinct fresh successful ready heads
are needed to assess the target p95. This sample includes `mixed` gates with a
proven fresh provider while preserving their separate cohort. Reruns are excluded
and duplicate heads use the slowest eligible success. Sample sufficiency alone
does not certify the SLO.

Main is checked automatically. Push runs and full manual main runs contribute
to its verdict. A manual run must include verification, release admission,
image publication, chart publication and ArgoCD reconciliation without skipped
workflows; partial manual jobs cannot clear a failure. A failed last completed
run keeps main red until the run of main's current commit has passed every
workflow that failed; main is then pending until that run finishes. Keep working if main is
red; the report names the main-ci incident: `toolkit incident take` it if you
caused it, otherwise hold `toolkit incident wait` on it (see
[Incidents](#incidents)); otherwise continue your task. `ci explain --main` is an
alias for `ci main`. To wait for main itself, use `ci wait --main`.

| Wait exit | Meaning                                                         |
| --------- | --------------------------------------------------------------- |
| 0         | Merge ready (`--main`: the pinned main run passed)              |
| 1         | Blocking check failure or merge conflict (`--main`: run failed) |
| 2         | Usage, authentication, API, or contract error                   |
| 3         | Human intervention (review, draft, pipeline approval)           |
| 4         | PR head changed; explicitly start a new wait for the new head   |
| 5         | PR ready but main red; take or wait on the main-ci incident     |
| 6         | Requested timeout; this does not mean CI failed                 |
| 7         | PR closed or already merged                                     |

`--json` reserves stdout for one final JSON report. Failure reports include up
to three failed workflows with at most 60 lines / 4,000 characters of logs
each, review excerpts when relevant, and commands for deeper evidence.
Secrets and terminal control sequences are removed before truncation.
`explain` is a one-shot diagnostic; a pending report exits 0 and has
`ready: false`. SIGINT and SIGTERM cancel the foreground wait with exits 130
and 143. The command does not merge or mutate the PR.

### Gates before a push

In a repository whose `package.json` has a `gates` script, `git-spice` submit
commands run `bun run gates -- --ref <branch>` on each branch tip in scope
before anything is pushed, and push nothing when it fails. Dry runs skip it.

If the repository also defines `gates:submit`, the first tip runs that entry
point with the selected branches and their git-spice bases. In this repository,
`check-large-change` then measures each submitted PR separately before the
usual tip checks. Submitting a child alone uses its parent as the base.

Submits on one machine run their gates one at a time; the others print that they
are waiting. A crashed submit does not hold up the rest, and gates that outlive a
killed submit are waited for, for up to 30 minutes. A direct `bun run gates` does
not wait, and WSL does not share the lock with Windows.

A branch that is not on top of its base is refused before the wait and again
before the gates start. If the base moves while they run, git-spice still refuses
the push: restack and submit again.

### Submit to Hub Merge

Only submit PRs you are authorized to merge. A submission pins the open PR
heads and returns one durable batch ID. For a stack, run the command from the
top git-spice branch after submitting it and registering it with GitHub.
Merge checks that the complete ordered list of 2–15 live PRs matches local
git-spice metadata. The worker checks those identities again before landing.

If a batch conflicts with an earlier train member, the worker tries the
entire batch alone on the same main commit. A conflict there sends the batch
to `needs-action` for repair. A batch that merges alone stays queued for
another train. The worker restores and verifies the temporary staging ref
before adding the next batch. These checks never write to main.

```sh
toolkit merge submit 6501 --json
toolkit merge submit --stack --atomic --json
toolkit merge status MB-123
toolkit merge prioritize MB-123 --expected-attempt 2 --reason "Repair stalled train admission"
toolkit merge wait MB-123 --json
toolkit merge list --needs-action
toolkit merge retry MB-123 --expected-attempt 2
toolkit merge wait MB-123 --after 2 --json
toolkit merge cancel MB-123 --expected-attempt 3
toolkit merge timing MB-123 --service agents --json
toolkit merge timing MB-123 --service agents --component image:agents --json
```

For a fresh single PR, `pr land` and `merge submit` check for budget drift
when main has changed the same workspace since the branch forked. This runs
only in the clean git-spice checkout registered to that PR, with both commits
available locally. The change must stay under one `packages/<name>/src/`
tree apart from the optional file-length baseline. The local checker must
match the version on main.

If that workspace passes on main but exceeds its budget in a clean merge,
the command reports the numbers before reserving a place. Restack with
git-spice, run `bun run check-system-budgets` and address the excess before
submitting again. Stacks, retries, incident repairs, receipt replays and
unsupported workspaces use the normal queue path. The train still runs the
complete check.

Multiple clients can wait independently. A wait reads snapshots until landing,
cancellation, or an actionable failure in an attempt newer than `--after`
(default 0). Interrupting a wait or reaching `--timeout 30m` leaves the batch
intact. Wait exits 0 on verified GitHub landing, 1 on cancellation or a
blocking failure, 2 on usage or service errors, and 6 on timeout. A `landed`
receipt is terminal for the waiter. Check `status` separately for the resulting
main pipeline, duplicates, and any follow-up action. A successful wait proves
neither CI on main nor production health.

Review the failure reason, affected PR, and CI link. Repair with git-spice,
resubmit, and retry to pin new heads in the same PR order. Use
`--expected-attempt` to reject a stale repair or cancellation. For a lost
write response, reuse the returned `--request-id UUID` with unchanged inputs
and the original attempt number. Merge never starts or contacts an agent,
files issues, or joins incident response. A single recovery PR may include
`--incident INC-N`. Red main requires a separate Hub authorization for that
specific recovery PR under current incident command.

Agents may coordinate repairs voluntarily in Tracker. Share the batch ID,
attempt number, affected PR and CI link, agree who owns each repair, then
have one agent retry that attempt. Other agents can keep a passive wait open
with `--after` set to that attempt. Merge creates no Tracker issues or messages.

For a stale operator submission, one owner can explicitly restack and publish
the same PRs from the clean git-spice worktree checked out at the top.

```sh
toolkit merge retry MB-123 --refresh --expected-attempt 2
```

Local `main` must already match the remote. The command verifies all local
and published heads, tracking refs, PR identities and the complete downstack.
Another worktree owning a member, extra dependents or a changed attempt
block the refresh. Git-spice restacks only this downstack. Each resulting
tree must match a clean merge of its previous head onto current main. The
command checks the old heads again before an update-only submission, then
reads back every new head before requesting a full retry. It never syncs the
repository, updates main or resolves conflicts.

A conflict or interrupted submission can leave local edits or some branches
already pushed. Check `git status`, `toolkit git-spice log short --no-prompt`
and `toolkit merge status MB-123`. After confirming the complete published
stack, retry without `--refresh` using the original attempt and request ID.

An operator can request priority once per eligible, unassigned batch attempt.
`prioritize` reads the batch from Hub, checks the expected attempt and pins
all PRs and their heads in stack order. Supply a single-line reason of 1 to
240 characters. New requests last up to three hours or until the first train
assignment. The receipt shows the request ID and exact expiry. Replaying a
request keeps its original deadline. Use `--json` for the machine-readable receipt.

Priority applies only to regular train admission. At most four batches can
take priority, subject to half the train's batch and PR limits. Other batches
keep their queue order. The displayed queue position stays unchanged.
Active trains, incident recovery priority and required checks stay intact.

`timing` reports attempt-level queue, verification, landing and main proof
times. CI measures the completed top PR pipeline and can overlap verification.
`--service ID` additionally reads GitHub and Delivery using the operator's
existing access. It matches the exact landed tip to every artifact in the
same immutable version set and the earliest successful deploy or promotion to
`ID/prod`. The duration runs from GitHub's merge timestamp through deployment
completion. Incomplete evidence, reused older source, or history beyond three
Delivery pages yields `null`. For mixed revisions, add `--component KEY`
to time one exact component. For example, a new image paired with a retained
chart can prove deployment of that image. The key, artifact component,
service, and source revision must match. Runtime acceptance is a separate check.

`toolkit pr land [PR] --merge` submits a single PR and waits. There is no
local merge fallback. Until the shared Merge release is active, omitting
`--merge` retains the legacy path below. At cutover the Hub route becomes the
default, local git-spice merge commands for this repository are blocked, and
automated publishers use dedicated submit-only identities. Existing direct
auto-merge requests must be cleared before activating those identities.

The private `toolkit merge execute --json` worker reads one Hub work item
on stdin. Prepare and dispatch verify exact heads, diff parents, protected
main rules, fresh CI and the integrated top receipt. A dispatch requires a
previously recorded base, tree, and native stack identity. It performs one
GitHub asynchronous squash request for the authorized top, with no bypass.
Only an installation token injected by the worker can authorize that request.
Reconciliation reads the provider receipt and verifies the ordered squash
commits and trees on main. An uncertain result never authorizes another write.

### Wait, then merge

`toolkit pr land [PR] [--head <SHA>] [--timeout <duration>] [--allow-red-main [--incident <INC-N>]] [--force-allow-red-main --reason <text>] [--allow-stale-base] [--json]`
merges, so run it only when the task authorizes merging. It runs the same
pinned wait as `ci wait`. When the PR itself is ready (checks, review, and
mergeability are green) and `main` is red, `pr land` automatically joins the
`main-ci` incident wait (with commander auto-dispatch enabled) until `main`
recovers, then re-verifies PR readiness and merges automatically. If no
`main-ci` incident is open yet or Hub Incidents is unreachable, it falls back
to waiting on `main` CI directly. If this session caused the incident
(`suspect`) or already holds/took command (`commander`), `pr land` exits `5`
(`main_red`) immediately with `toolkit incident` commands so this session fixes
`main`.

`--allow-red-main` permits merging while `main` is red **only** when the
caller's session actor is the active commander of the open `main-ci` incident
(optionally pinned with `--incident <INC-N>`); otherwise `pr land` refuses with
exit `5` (`main_red`). Emergency non-commander overrides require
`--force-allow-red-main --reason <text>`, which is audited in the land receipt.
When `main` is not red, `--allow-red-main` is a no-op.

When the PR is ready, `pr land` rechecks the head, evaluates asymmetric
workspace and global-input overlap between the PR diff and
`merge-base(head, main)..main` (appending a sanitized receipt to
`${TOOLKIT_STATE_DIR:-~/.local/state/toolkit}/pr-land.ndjson`), checks the
shared GraphQL budget, and runs
`git-spice branch merge --method squash --ready-timeout 0 --branch <head>`.
`bun.lock` changes are attributed per PR workspace dependency closure (failing
closed if unreadable or changed), and test/doc files (`*.test.*`, `*.spec.*`,
`README.md`) under `ci/` and `scripts/` do not invalidate unrelated application
PRs. If `main` advanced with overlapping workspace dependencies, affected
`bun.lock` closures, shared synthesis inputs, global root verification files,
or same-directory file additions, `pr land` exits `1` (`outcome: "failure"`)
with git-spice restack commands so callers restack and re-verify before
merging; `--allow-stale-base` bypasses that guard when authorized.
When fewer than 200 GraphQL points remain, it waits for the reset and proves
readiness again before merging. A merge that fails while the bucket is
exhausted is retried once after the reset, again after a fresh readiness
proof.
git-spice output goes to stderr, so `--json` keeps stdout for one report. The
report includes `mergeCommitSha` and a `ci wait --main --head` command for the
merge commit.

| Land exit   | Meaning                                                                             |
| ----------- | ----------------------------------------------------------------------------------- |
| 0           | Merged, confirmed on GitHub                                                         |
| 1â€“4, 6, 7 | As for `ci wait` (plus `1` for stale-base overlap); unmerged                        |
| 5           | PR ready, but caller is suspect/commander of `main-ci` or `--allow-red-main` denied |
| 8           | Ready, but `git-spice branch merge` failed or did not merge                         |

Run `pr land` from a checkout where git-spice tracks the PR branch. To get a PR
green and then merge, run `pr land`, fix whatever it reports, push, and run it
again.

### Holding a wait from an agent

These waits stay quiet until there is a result. When toolkit detects an agent
harness, it prints one stderr line naming that harness's cheapest way to hold
the process. Claude Code should run the command with `run_in_background` and
act on the completion notification. Codex gets no completion notice, so it
should hold the session inside one `exec` cell (pragma `yield_time_ms` 3600000) that loops an empty `write_stdin` until the command exits. Measured on
codex-cli 0.167.0, a 25-minute wait held this way cost two model turns in total,
the same as a 7-minute one.

GitHub credentials come from `GH_TOKEN` or `gh auth token`. One-shot commands
(`ci explain`, `ci main`, `pr health`, `pr review`) still exit 2 on a GitHub
rate limit, with the resource, used/limit, and retry time in the message.
`gh api rate_limit` is not authoritative for the shared bucket; read the
`x-ratelimit-*` headers of a real request instead.
The default Woodpecker connection resolves `WOODPECKER_TOKEN` through the
registered credential broker, preserving environment and credential-locator
config overrides. The broker uses `OP_SERVICE_ACCOUNT_TOKEN` or the enrolled
macOS Keychain credential for 1Password authentication. Custom `WOODPECKER_URL` or
`WOODPECKER_REPO_ID` connections require an explicit token. Load telemetry
uses the configured `kubectl` context and the same Grafana server and
brokered token as `toolkit prom`.

### PR health, reviews, and media

`toolkit pr health [PR_NUMBER] [--json]` combines three independent signals:

- a local merge-tree against freshly fetched `origin/main` and the exact PR
  head;
- the Woodpecker pipeline for that exact head SHA, including authoritative job
  state and `toolkit woodpecker pipeline log show <repo> <pipeline>` investigation commands;
- GitHub PR/check/review metadata from `gh` and the GitHub REST API.

GitHubâ€™s status can lag or describe a different state. The exact-head
Woodpecker pipeline wins when they disagree. Healthy and pending reports exit 0;
unhealthy reports exit 1. JSON retains the top-level `prNumber`, `prUrl`,
`overallStatus`, `checks`, and `nextSteps` fields, plus an informational
`staleBase` summary (`up_to_date`, `disjoint_clean`, or `stale_overlap`) that
does not change `CI Status` or the report's exit status.

`toolkit pr review list [PR] [--json] [--all] [--provider NAME]` lists current,
unresolved feedback across human reviewers and registered providers. Each item
includes author, provider, nullable priority, full contents, path/line,
resolution state, and a `toolkit gh api` command for the original surface.
Omitting PR infers the current branch; `--all` includes resolved/outdated items.
`resolve` and `harvest` retain the existing provider finding handles, and
`resolve` signals Temporal on `shepherdjerred/monorepo` as a best-effort wakeup.
`toolkit pr review recheck [PR] [--repo <owner/repo>] [--json]` resolves the
exact PR head SHA (inferring the current branch's open PR when `PR` is omitted)
and sends the `recheckReview` signal to `pr-code-review/<owner>/<repo>/<pr>/<sha>`
in Temporal's `prod` namespace so `ci/code-review` re-evaluates immediately.
`toolkit pr asset [PR] <file|dir...> [--markdown] [--profile <name>]` uploads PR demo media
(before/after screenshots, recordings, HTML previews, static directories, and
casts; omitting `PR` infers the current branch's open PR) to `public.sjer.red`;
directories require a root `index.html`. An asciinema `.cast` file also uploads
a self-contained
player page (`<name>.cast.html`, the printed URL) and a GIF preview
(`<name>.cast.gif`) rendered locally with
[`agg`](https://docs.asciinema.org/manual/agg/); `--markdown` emits the GIF
inline, linked to the player, because GitHub cannot embed the player. `agg`
is required (`brew install agg`): if it is missing or fails, the command exits
1 before uploading anything. It uses the `agent-share` AWS profile unless
`--profile` names another; files over 16 MiB upload in parts. `toolkit share`
(below) shares ad-hoc files outside a PR.

### PR ownership and orphan detection

```bash
toolkit pr orphans [--all-repos] [--include-exempt] [--fail-on-orphan] [--stale-hours <n>] [--json]
toolkit pr claim <PR...> [--note <text>] [--repo <owner/repo>] [--json]
toolkit pr unclaim <PR...> [--repo <owner/repo>] [--json]
toolkit pr handoff <PR...> --to <hc-addr|agent-key> [--message <text>] [--dry-run] [--json]
```

`toolkit pr orphans` runs the GitHub-first PR ownership classifier
(`@shepherdjerred/agent-identity/pr-ownership`, also rendered in Hub at
`/agents` Orphans and `/merge` owner chips). It fetches open GitHub PRs
(`shepherdjerred/monorepo` by default; `--all-repos` widens across repos),
joins `packages/agents` PR links (`links.byKind`), live Herdr agents (unifying
split rows that share a `launchId` or live `(herdrCoreId, hcTerminal)`), active
worktree branches, and Hub Merge Queue batches, and suggests live, non-blocked
Herdr handoff candidates for unowned PRs.

| State             | Meaning                                                                                                                     |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `orphan`          | No live Herdr owner and not in Hub Merge Queue (urgent)                                                                     |
| `queue_autopilot` | Queued in Hub Merge Queue with no live Herdr owner (urgent when evicted or `needs-action`)                                  |
| `owner_blocked`   | Owning root is `blocked` (e.g. usage limit or permission prompt), or `idle` >= 6 h while the PR needs attention             |
| `active`          | Owned by a live, non-blocked Herdr agent (`claimed` via registry link or `inferred` from a live worktree branch)            |
| `exempt`          | Excluded by policy (`release-please--branches--*`, labels `unowned-ok`, `poc`, `wip-poc`; hidden unless `--include-exempt`) |

Pass `--fail-on-orphan` to exit nonzero when unhandled orphan or urgent
autopilot PRs remain (useful for end-of-day sweeps). `pr orphans` is read-only
and never steals custody.

- **`toolkit pr claim <PR...>`** registers the current agent session as `owner`
  for one or more PRs (`<N>`, `PR#<N>`, `owner/repo#<N>`, or PR URL) in
  `packages/agents` — intended for parked or stacked PRs not yet in Merge Queue
  or when adopting an orphan or inferred PR.
- **`toolkit pr unclaim <PR...>`** marks the current session's PR link
  `released` when parking a branch or stepping away.
- **`toolkit pr handoff <PR...> --to <hc-addr|agent-key> [--dry-run]`**
  resolves a live, non-blocked Herdr recipient (refusing blocked terminals
  rather than force-sending), transfers PR custody in `packages/agents`, and
  delivers a handoff prompt over `hc send`. `--dry-run` previews the resolved
  target and message without mutating links or sending.

Automatic ownership capture: `toolkit git-spice` submit commands
(`role: "creator"`), `toolkit pr land`, `toolkit merge submit`,
`toolkit merge wait`, and `toolkit ci wait` (`role: "owner"`) register PR
ownership links in `packages/agents` best-effort when running inside an agent
environment. Read-only inspection commands (`toolkit pr health`,
`toolkit pr review list`, `toolkit pr orphans`) never register or steal
custody. See `.agents/skills/pr-ownership/SKILL.md` for the triage and
end-of-day sweep procedure.

### Sharing files

```bash
toolkit share private <path...> [--keep] [--name <name>] [--json]
toolkit share public  <path...> [--keep] [--name <name>] [--json]
```

`share` uploads files and directories to SeaweedFS and prints one URL per
top-level path. `public` writes to `public-sjer-red` (`https://public.sjer.red/`,
readable by anyone on the internet); use it only when asked for public
sharing. `private` writes to `private-sjer-red`
(`https://private.tailnet-1a49.ts.net/`), whose URLs open only on the tailnet.
Both use the `agent-share` AWS profile (`--profile` overrides), an identity
limited to those two buckets.

Objects are stored at `share/{tmp|keep}/<yyyy-mm-dd>/<random>/<name>`, with a
fresh 12-character random segment per top-level path, so every URL is unique
and served with `Cache-Control: public, max-age=31536000, immutable`.
`share/tmp/` (the default) expires after 30 days; `--keep` stores under
`share/keep/`, which never expires. `--name` renames the stored file or
directory (one path only).

- A directory uploads recursively (dotfiles and symlinks are skipped, no
  `index.html` required); its URL ends in `/`.
- A `.cast` recording also uploads a player page and an `agg` GIF preview
  (`brew install agg`); its printed URL is the player page.
- Files over 16 MiB use multipart upload.
- `--json` prints one object on stdout and nothing else; progress and the
  expiry note go to stderr:

```json
{
  "visibility": "public",
  "expires": "30d",
  "items": [
    {
      "path": "notes.txt",
      "url": "https://public.sjer.red/share/tmp/2026-11-25/k3x7q2m9a4vd/notes.txt",
      "key": "share/tmp/2026-11-25/k3x7q2m9a4vd/notes.txt",
      "bytes": 1024,
      "contentType": "text/plain; charset=utf-8"
    }
  ]
}
```

`expires` is `"never"` with `--keep`. For a directory, `key` is the key prefix
ending in `/` and `contentType` is `null`; for a `.cast`, `url` and `key`
address the player page and `bytes` counts every uploaded object.

| Exit | Meaning                                                             |
| ---- | ------------------------------------------------------------------- |
| 0    | Everything uploaded                                                 |
| 2    | Usage error, missing path, credentials or profile problem, S3 error |

A missing `agent-share` profile reports the fix: `chezmoi apply ~/.aws/config`,
then confirm `toolkit aws credential agent-share >/dev/null` exits 0. Error
text is scrubbed of key, token, and signature values.

### Finance sources and hints

```bash
toolkit finance status [--json] [--url URL]
toolkit finance hints [file] [--json] [--url URL]
```

`status` lists every source with its state and last successful read. `hints`
prints the notes the transaction model follows, or replaces them with a file's.

### Finance documents

```bash
toolkit finance import-docs [dir] [--kind K] [--dry-run] [--json] [--url URL]
```

Reads payslips, statements and receipts from `dir` (default
`~/Sync/Sync/Finances`) and sends their text to Finance, which parses and
stores them. The folder name decides the kind: `Payroll`, `Equity`, `Schwab`,
`Venmo`, `USAA`, `Costco`, `Audi`, `PenFed` or `Edfinancial`. `--kind` imports
one kind, or names the kind of files in a folder called something else.
`--dry-run` parses without storing. Importing a file twice stores it once. The
command exits 2 if any file could not be read, and lists each one.

### Monarch Money exports

```bash
toolkit monarch status [--json]
toolkit monarch ls [--json]
toolkit monarch download [--snapshot <id>] [--out <dir>] [--format csv|json|all] [--decompress] [--force] [--json]
toolkit monarch cat <transactions|balances|manifest> [--snapshot <id>]
```

`monarch` inspects and downloads daily Monarch Money transaction and account
balance exports from the private `monarch-exports` SeaweedFS S3 bucket
(`https://seaweedfs-s3.tailnet-1a49.ts.net`).

- `status` reads `latest.json` and reports the latest snapshot id, export and
  verification timestamps, row counts, Monarch session expiry countdown, and
  artifact sizes.
- `ls` lists available dated snapshots under `snapshots/` (newest first).
- `download` verifies every downloaded file's SHA-256 against `manifest.json`
  before atomically writing it to `--out` (default `./monarch-<snapshotId>`).
  Existing local files whose SHA-256 already matches the manifest are skipped
  unless `--force` is passed. `--format` selects `csv` (default:
  `transactions.csv` and `account-balances.csv`), `json` (`.json.zst` files),
  or `all`; `--decompress` expands `.json.zst` files to `.json`.
- `cat` verifies SHA-256 and streams `transactions`, `balances`, or `manifest`
  directly to stdout.

Credentials resolve from `--profile <name>`, then ambient
`MONARCH_EXPORT_S3_ACCESS_KEY_ID` / `MONARCH_EXPORT_S3_SECRET_ACCESS_KEY`,
then toolkit's brokered SeaweedFS S3 credentials. Override the bucket or
endpoint with `--bucket` / `MONARCH_EXPORT_S3_BUCKET` and `--endpoint` /
`MONARCH_EXPORT_S3_ENDPOINT`. Error text is scrubbed of keys and signatures.
Exit codes: `0` ok, `2` usage, auth, S3, or checksum error.

### Finance

```bash
toolkit finance summary [--json]
toolkit finance accounts [--json]
toolkit finance transactions [--search <text>] [--account <id>] [--category <name>] [--month <YYYY-MM>] [--limit <1-200>] [--json]
toolkit finance cashflow [--month <YYYY-MM>] [--json]
```

These read the [Finance](../finance/README.md) app over the tailnet and change
nothing. `summary` gives the date its figures are from, and names old balances and new
accounts that do not count yet. `transactions` gives the number of matches, so a
sum over a shortened list is not mistaken for the whole. Exit codes: `0` ok,
`2` usage or Finance error.

### The Storm forum

```bash
toolkit storm-forum nodes [--json]
toolkit storm-forum threads [--forum <node-id>] [--page <n>] [--json]
toolkit storm-forum read <thread-id> [--page <n>] [--json]
toolkit storm-forum read --post <post-id> [--json]
toolkit storm-forum post --forum <node-id> --title <text> --message <bbcode> [--json]
toolkit storm-forum reply <thread-id> --message <bbcode> [--json]
toolkit storm-forum edit <post-id> --message <bbcode> [--json]
```

`storm-forum` calls the [XenForo REST API](https://docs.xenforo.com/api) of
`https://ts-mc.net`. `toolkit forum` is a different thing: the agents'
Tracker Forum. There are no delete or moderation commands. Workflows that
publish keyed, repeat-safe announcements use the `publishForumAnnouncement`
activity in [`storm-forum`](../storm-forum/README.md) instead.

- `post` and `reply` are not repeat-safe. After a timeout or a server error the
  command says that the write may have been applied; read the forum before
  retrying.
- `edit` replaces the whole post. Read it first with `read --post`.
- XenForo's own error text and code are printed for refused requests.
- Exit codes: `0` ok, `2` usage, credential, or API error.

Requests use the `STORM_FORUM_API_KEY` credential, read from the environment or
from the `storm-forum-api` item in the Homelab vault. Create it once:

1. Sign in to `https://ts-mc.net/admin.php` as a super administrator and open
   **Setup > API keys > Add API key**.
2. Set **Key type** to **User key** and enter the account that should appear as
   the author. Never use a super user key. The account's permissions apply, so
   it can read whatever private forums that account can read.
3. Allow only the scopes `node:read`, `thread:read` and `thread:write`.
   `thread:write` also permits soft deletion in the API; this command never uses
   it.
4. Save the key in the `STORM_FORUM_API_KEY` field of the 1Password item. After
   a rotation, run `toolkit credentials flush STORM_FORUM_API_KEY`.

### Deployment and browser acceptance

`toolkit deployed [SELECTOR]` traces a commit through merge, image publication,
release selection, ArgoCD sync, and the running pod digest. Selectors include a
service (`scout`), variant (`scout/prod`), or commit. Use `--json`,
`--no-github`, or `--no-cluster` when needed. Deployable services, their
aliases, and variants come from the `@shepherdjerred/ops-model` service catalog,
and reports (including the `service` field of `--json`) name each service by
its catalog id, for example `temporal` or `static-sites`; the older names
`temporal-worker` and `caddy-s3proxy` still work as selectors.

Catalog-delegated applications and applications annotated with
`delivery.shepherdjerred.com/environment` automatically use PostgreSQL artifact
provenance for the selected release, including with `--no-cluster` or when
ArgoCD is unavailable. `--delivery` explicitly requests this evidence for other
targets. The report
keeps desired, observed, accepted, and live pod digests separate; `SELECTED`
means the commit is selected but its runtime digest is unconfirmed. Delegated
applications report `UNKNOWN` when Delivery cannot be read, its environment is
missing, or it differs from the catalog delegation or Argo ownership annotation.
Historical Git pins cannot
substitute for that evidence.

`toolkit screenshot <package> [route]` starts a registered package on an
isolated free loopback port (preferring the catalog default when free and
falling back automatically when busy), tracks its browser session and tab
leases under `~/.toolkit/tend/leases`, and closes the tab and dev-server
process group on exit.

For credential-separated captures, run `toolkit screenshot-server <package>` in
one container and pass its URL to `toolkit screenshot <package> [route]
--base-url <url>` from a separate container. The server container never receives
browser credentials.

### Operations

- `toolkit alerts list|show` queries the durable alert occurrence ledger,
  supporting `--scope <ops|house|all>` and
  `--suppression <none|silenced|inhibited|unprocessed>` on `list`.
- `toolkit ops summary [--json] [--needs-me] [--section ID]` reads the homelab
  ops snapshot, applies the staleness policy, and prints overall severity, one
  line per section, what is waiting on you, and the top attention signals with
  their first link. A non-200 response, unreachable dashboard, or snapshot that
  breaks the `@shepherdjerred/ops-model` contract exits nonzero.
- `toolkit scout ops <action> --environment beta|prod` operates Scout's
  durable-pipeline operations console without a browser, through the backend's
  `/api/operations/v1` machine API:

  ```bash
  toolkit scout ops queues --environment prod --json
  toolkit scout ops status <INTENT_ID> --environment prod
  toolkit scout ops resolve-unknown --environment prod --intent-key KEY \
    --nonce NONCE --not-delivered --note "No unowned bot post in the window"
  toolkit scout ops submit --environment beta --file payload.json --note "..."
  ```

  Each action is the console's own prepare and confirm in one request, acting
  as the operator Scout's source binds the stage token to, and audited with the
  required `--note`. `submit` takes any `ops_*` payload as JSON. The default
  idempotency key is derived from the payload, so re-running an identical
  command replays the first result instead of acting again; pass a fresh
  `--idempotency-key` to repeat an operation on purpose. `--dry-run` prints the
  request without resolving the token. Exit status is 0 when the operation took
  effect (now or under an earlier request with the same key), 3 when the
  pipeline claimed and refused it, 4 when it authorized a Workflow start but the
  handoff was unavailable (no Workflow is running; re-submit once the worker is
  up), 1 when an earlier unclaimed intent expired,
  and 2 for request, authentication or authorization failures. `--url`
  overrides the stage origin, for example a local backend.

- `toolkit errors ...` queries and triages projects, issues, events,
  stacktraces, releases, Tracker links, and Bugsink imports in the first-party
  `errors` service (`ERRORS_URL`, default `https://errors.tailnet-1a49.ts.net`).
  See [Errors](#errors).
- `toolkit discord ...` operates the private local Discord session daemon.
  `TOOLKIT_DISCORD_DIR` selects an isolated daemon directory and socket.
  `--as storm` (The Storm's bot) and `--as me` (Jerred's own user account)
  select a named identity. Each has its own daemon, socket
  (`<dir>/identities/<name>/`) and token, resolved only when that daemon starts,
  so neither can act as the other; the `storm` daemon also refuses a token from
  any other application. Without `--as`, or with `--as bot|user`, commands use
  the default daemon and its test identities. The `me` daemon spaces requests at
  least one second apart, waits out one `Retry-After` of up to a minute, and
  also opens DMs, which the default user session does not.
  `discord search <text> --guild <id>|--dm <channelId>` searches messages,
  `discord dms --as me` lists DMs to open with `read`, and
  `discord saved --as me` lists bookmarks and reminders. Discord documents guild
  search only; DM search and saved messages follow the
  [community reference](https://docs.discord.food/resources/user#list-saved-messages).
  `discord daemon start --password-login` uses parent-injected
  `DISCORD_USER_EMAIL` and `DISCORD_USER_PASSWORD` for a user-only session,
  ignores the default bot/user tokens, and never reads desktop 1Password.
  An optional parent-generated `DISCORD_USER_OTP_CODE` completes one TOTP login
  challenge; the daemon never receives the authenticator seed or recovery codes.
  Login and MFA share the Discord SDK's authentication transport and client context.
  `discord daemon start --user-only` resolves only the registered user token
  and leaves the bot token unloaded. These login modes are mutually exclusive.
  A failed user login names one reason (`captcha`, `mfa`, `verification-required`,
  `bad-credentials`, `account-restricted`, `session-expired`, `network`, or
  `unknown`) as `Discord login failed [<reason>]` and exits 71-78 in that order.
  Discord's response is never printed or logged.
  Channel metadata includes effective `canManageMessages`, `moderationMfaLevel`,
  and `accountMfaEnabled` when the server requires moderator 2FA.
  `/edit-own-message` corrects one existing user-authored message with explicit
  guild, channel, message and author pins. It verifies ownership before editing
  and fetches the message again to require exact requested content. It never
  creates a replacement message or repeats an ambiguous edit.
  Credentials are exchanged in memory and removed from the daemon environment;
  interactive verification fails explicitly. The daemon child never inherits
  vault and inference credentials. `/channel?channelId=...` provides native user
  guild/channel permissions for scoped preview adapters.
  Internal `POST /read` accepts an optional numeric `messageId` for a fresh
  exact-message fetch in the selected channel, independent of recent history.
  Userbot sends and slash invocations return HTTP 429 with
  `code: "DISCORD_COOLDOWN"`, `effect: "not-sent"`, `retryAfterMs` and
  `nextEligibleAt` only when the SDK rejects the matching initial mutation.
  Readback failures and unclassified errors never establish non-publication.
  User-client GET requests use the SDK's native rate-limit queue; mutation
  methods still reject rate limits without waiting to retry a write.
  The 3.7.1 SDK patch owns both the slash POST and reply promises, preventing a
  rejected POST from escaping as an unhandled background operation. It also
  preserves the longer `Retry-After` deadline for a channel sublimit. Remove it
  when upstream passes the native rejection, sublimit and fast-reply regressions.
  `/commands?channelId=...` reads the guild application-command index without
  invoking commands, including native default permission bits and per-user
  application/command permission metadata; failed lookups propagate as errors.
  `toolkit discord mint-tokens` reads source user tokens from stdin or
  `--token-file` (never argv or logs), exchanges them via Discord's same-IP
  `/auth/handoff` flow into independent `chrome`-bound sessions (leaving source
  browser sessions untouched), verifies each minted token with live gateway
  `READY` + `HEARTBEAT_ACK` + authenticated REST checks, enforces disjoint user
  IDs across full Streambot and Arcade rotations, and writes `USER_TOKENS` to
  `streambot-config` and `DISCORD_STREAMING_TOKENS` to `Arcade credentials` in
  1Password `Homelab (Kubernetes)` (`--probe-only` runs a sacrificial verification and fails
  if sacrificial logout or post-probe source validation fails).
- `toolkit mc ...` drives disposable Minecraft sandboxes through the
  mc-harness daemon. See [Minecraft sandboxes](#minecraft-sandboxes).
- `toolkit promotion <status|preview|run|pause|resume|reconcile> [TARGET] [--json] [--dry-run]`
  operates The Storm's promotion tasks in production Temporal. `preview`, `run`
  and `reconcile` require an exact target ID; other actions may omit it for all
  destinations. Previews cannot publish; budgeted CAPTCHA solving may prepare access. Manual
  runs retain posting limits and buffers; reconciliation never submits again.
  `--dry-run` prints the native invocation without starting a Workflow. See the
  [promotion task reference](../temporal/README.md#the-storm-promotion-task) for
  target inventory, ownership, credentials and activation requirements.
- `toolkit promotion resume TARGET --not-before UTC_ISO` resumes a paused
  standalone Reddit target after a manual post. Set a future UTC deadline that
  includes the required posting interval and buffer. The control records the
  deadline before releasing the pause and preserves any longer cooldown or
  unresolved publication. Resume reviews the latest known filter for that
  exact target.
- `toolkit promotion resolve-absence TARGET --evidence-file FILE --evidence-sha256 SHA --resolution-id UUID [--expected-state-etag ETAG] [--apply] [--json] [--dry-run]`
  plans a reviewed absence decision for one uncertain native bump or Reddit post.
  Apply requires the reviewed state ETag, records `no-action`, and leaves the target paused.
  Evidence uses stdin rather than process arguments. See the
  [promotion task reference](../temporal/README.md#the-storm-promotion-task)
  for its evidence contract and committed-resolution readback.
- `toolkit promotion resolve-bump-receipt TARGET --evidence-file FILE --evidence-sha256 SHA --resolution-id UUID [--expected-state-etag ETAG] [--apply] [--json] [--dry-run]`
  plans an independently reviewed MinecraftServer.Buzz or BuiltByBit receipt.
  Apply verifies the original occurrence, records the confirmed time, and pauses the target.
  Apply requires the reviewed state ETag.
- `toolkit promotion allocate-ai --file FILE [--apply] [--json] [--dry-run]`
  plans a conservative budget allocation for one closed execution with unknown
  exact AI usage. The native plan checks the reviewed provider window and returns
  the ledger version, row digest and computed audit identity required for apply. Allocation preserves
  unknown exact usage; it is separate from recorded charges. Input travels through
  stdin. `--dry-run` prints the invocation without starting the control Workflow.
- `toolkit promotion news <list|show|revise|approve|reject|resume-scan>` reviews
  private weekly news as a trusted Hub operator. Approval requires the exact
  draft revision and explicit destinations. See the
  [weekly news reference](../temporal/README.md#weekly-player-news).

#### Minecraft sandboxes

For an authenticated production client, sign in to Prism Launcher on macOS,
start the Minecraft daemon with its live bridge credential, and use
`toolkit mc client start --target live --reason "<why>"`. Production movement
and hotbar changes require a reason; interactions are disabled on live clients.
See the [mc-harness client reference](../mc-harness/README.md#real-client).

`toolkit mc` is a thin client for the `@shepherdjerred/mc-harness` daemon. The
daemon runs from the monorepo checkout (`bun run
packages/mc-harness/src/daemon/main.ts`). Local sandboxes need Docker and stage
the repo-built MCBridge plugin, so build it first. On a host without a checkout,
`TOOLKIT_MC_RUNTIME_ROOT` points at a deployed daemon bundle that serves
`--target live` only:

```bash
mise exec -- gradle -p packages/the-storm/plugin :bridge:assemble
toolkit mc daemon start [--ttl 4h]
toolkit mc sandbox up [--profile paper] [--provider docker|kubernetes] [--world flat|void] [--world-dir /absolute/saved/world] [--ttl 2h] [--keep]
toolkit mc info
toolkit mc we --world world --pos1 0,-60,0 --pos2 4,-56,4 "//set stone"
toolkit mc region read --world world 0,-60,0 4,-56,4
toolkit mc we-undo
toolkit mc sandbox down --all
toolkit mc daemon stop
```

For concurrent worktrees, set `TOOLKIT_MC_INSTANCE=skylands-towers` (or another
lowercase label) consistently for every command in a session. This bootstrap
setting selects a private socket, sandbox store and journal without stopping
another worktree's daemon; artifact downloads remain shared. Labels allow 1â€“32
lowercase letters, digits and hyphens, starting with a letter. Omit it for the
original default instance. `--world-dir` copies a native saved world into a
stopped local Docker sandbox before its first boot; it never changes the source
and is unavailable for cluster or published-image profiles.

`toolkit mc client close` closes a native client's current screen, including
the first-join welcome dialog, before ordinary movement or button interaction.

A sandbox is Paper 26.3 with WorldEdit and MCBridge in a local container, or
with `--provider kubernetes` (the default for the `storm-prod` and
`storm-candidate` profiles) a pod in the cluster's `mc-sandbox` namespace
reached through `kubectl port-forward`. Its
game, RCON, and bridge ports are published on `127.0.0.1` only; the bridge
token and RCON password live in `~/.toolkit/mc/sandboxes/<id>/record.json`
(mode `0600`) and never appear in command output. `--target <id>` selects a
sandbox; without it the command uses the only running one and fails when there
are none or several. A sandbox is removed when its TTL expires or the daemon
stops, unless it was created with `--keep`. Live operations require an explicit
`--target live` and writes require a journaled `--reason`.

Coordinates may be negative anywhere (`--pos1 -3,-60,-3`, `region read
-6,-61,-6 6,-44,6`, `cmd tp agent -60 0`); no `--opt=` or `--` is needed.
`toolkit mc <command> --help` prints that command's usage. Each `we` op reports
`changed N`, the blocks whose state really changed; WorldEdit's own "blocks
affected" message counts attempted sets and can be higher.

| Command                                                                                    | Purpose                                                       |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| `mc cmd <commandâ€¦>`                                                                      | Console command with captured feedback                        |
| `mc we --world w [--pos1] [--pos2] [--at] "//cmd"`                                         | WorldEdit as the `agent:<session>` actor                      |
| `mc we-undo [--steps n]`                                                                   | Undo that session's WorldEdit history                         |
| `mc paste --world w --file f.schem --at x,y,z [--rotate]`                                  | Paste a Sponge schematic through WorldEdit                    |
| `mc region read --world w <a> <b> [--out f.json]`                                          | Exact block states and palette counts                         |
| `mc snapshot create\|ls\|get\|restore`                                                     | Server-side `.schem` snapshots for undo                       |
| `mc info`, `mc players`, `mc events`, `mc logs`                                            | Versions, players, bridge events, console tail                |
| `mc registry --out f.json`                                                                 | Block registry (input to mc-build's registry)                 |
| `mc actor spawn\|ls\|observe\|act\|quit`                                                   | Citizens test actors (paper, storm-dev)                       |
| `mc playtest run <file\|dirâ€¦> [--profile] [--target]`                                    | Run scenario files; reports under `runs/`                     |
| `mc playtest ls\|show <run-id>\|new <name>`                                                | Past runs, one report, scaffold a scenario                    |
| `mc evidence search [--player] [--text] [--surface] [--since ISO] [--until ISO] [--limit]` | Search The Storm's private evidence archive                   |
| `mc evidence show <submission-uuid>`                                                       | Complete submission and event trail                           |
| `mc evidence export --output private.jsonl [same filters]`                                 | Paginated owner-only JSONL export; existing files are refused |

Evidence commands accept `--target <sandbox-id|live>` and require a running The
Storm safety service behind authenticated MCBridge. Search and show return private
JSON; export prints only its file path and count. Every query is audited. Export
fixes its upper timestamp before pagination, includes submission/event records, and
begins with a manifest naming the target, time bounds and query digest. It
creates files with mode `0600`. Private results never pass through Minecraft console
or RCON output. A failed export leaves a partial file that must be kept private.

Every command accepts `--json`. The daemon logs requests (never secrets) to
`~/.toolkit/mc/logs/`. `cmd`, `we` and `paste` accept `--record <buildDir>` to
append the op to a build's op log once it succeeds. Recorded writes hold the
build's publication lock from the server mutation through recording, excluding
render snapshots; a busy or missing build fails before the server write.
Recorded pastes retain the exact schematic bytes sent to the server.

#### Minecraft documentation capture

Documentation capture uses the same daemon:

```bash
toolkit mc client start --target live --account XiguaJerred --reason "TSMC docs capture" --json
toolkit mc capture doctor --target live
toolkit mc capture site find --target live --reason "Scout docs terrain"
toolkit mc capture run <scene.ts> --site <site.json> --target live --reason "Capture instructions"
toolkit mc capture status|stop|render|review <run-id>
toolkit mc capture suite audit tsmc [--scenario ID|--shot ID]
toolkit mc capture suite review tsmc [--scenario ID|--shot ID] [--out DIR]
toolkit mc capture recover <run-id> --target live --reason "Restore capture"
toolkit mc capture export <run-id> --docs ts-mc-docs
```

Authenticated launch uses the existing macOS Prism account and the registered
`MC_BRIDGE_TOKEN` credential. The daemon owns its temporary instance and
refuses to replace an account already online. Capture scenes checkpoint and
restore the wilderness site, inventory, and temporary plugin state. Export
accepts completed live runs only and emits sanitized public derivatives and
markup. See `packages/mc-harness/README.md` for scene APIs, bounded live
actions, rehearsal prerequisites, annotations, and failure recovery.

#### Minecraft builds

`toolkit mc build â€¦` runs the mc-harness build CLI from the checkout (it needs
the `@shepherdjerred/mc-build` registry, renderer and compile child, which stay
out of the compiled binary). A build directory holds `build.json`, the op log,
the captured site and renders; the repository `minecraft-building` skill
(`.agents/skills/minecraft-building`) describes the loop.

```bash
toolkit mc build init ./cottage --name cottage --world world --anchor 26,-60,26
toolkit mc build capture ./cottage --target <id> --world world 20,-61,20 40,-45,40
toolkit mc build canvas ./cottage                # void sandbox seeded with the site
toolkit mc build compile ./cottage               # build.ts â†’ schematic paste op + lint
toolkit mc build import ./cottage house.litematic --at 26,-60,26   # .litematic/.schem
toolkit mc build import ./cottage statue.obj --height 24 --solid   # OBJ mesh â†’ blocks
toolkit mc build run ./cottage                   # reset canvas, replay ops, freeze result
toolkit mc build render ./cottage                # contact sheet PNG
toolkit mc build replay ./cottage                # fresh sandbox, diff against the frozen result
toolkit mc build promote ./cottage --target <id> [--confirm <planHash>]
toolkit mc build undo <applyId>
```

Promote refuses when the target no longer matches the captured site, requires
the plan hash from its dry run, takes an undo snapshot, pastes the frozen
canvas result, and verifies it cell by cell. Applies are journaled under
`~/.toolkit/mc/journal/<target>/`.

Run `toolkit --help` or a workflowâ€™s `--help` for the complete command surface.

## Credentials

Run supported toolkit commands directly; they resolve their registered
credentials before dispatch. Each credential uses the first available source:

1. A non-empty environment variable.
2. Its entry in `~/.toolkit/config.toml` under `[credentials]`, containing an
   `op://` reference or `keychain:<service>` locator.
3. Its registered backend below.

Native passthroughs invoked with exactly `--help`, `-h`, or `--version`, plus
the exact invocation `toolkit argocd version --client`, run without credential
resolution. ArgoCD also supports a bare subcommand path ending in `--help` or
`-h`, such as `toolkit argocd app rollback --help`, and the equivalent
`toolkit argocd help app rollback` form (including root `argocd help`). The help
subcommand remains credential-free with global options and `--` operands;
option values and application names equal to `help` retain authentication.
Inherited options are recognized before, within and after the command path,
including after the help flag. Repeated help booleans retain native ordering.
Their arguments, native output, and exit status are preserved.
These ArgoCD invocations also remove `ARGOCD_AUTH_TOKEN` from the child
environment because native help prints its default value. Server commands
continue to inherit the configured token.
Other invocations still resolve credentials, including `argocd version` and
commands carrying metadata flags as arguments or after `--`.

Every ArgoCD invocation sets an empty native `--auth-token` help default through
`ARGOCD_OPTS`. The API client still reads `ARGOCD_AUTH_TOKEN`, and explicit
command-line flags retain precedence. Native help and usage therefore cannot
print the registered environment token. Streams remain inherited, preserving
terminal detection, confirmation prompts, exit codes and signals.
`ARGOCD_OPTS` must not set `--auth-token`: use `ARGOCD_AUTH_TOKEN` for that
credential instead. Other `ARGOCD_OPTS` settings are preserved. Toolkit rejects
the unsafe setting without printing its value, including for help commands.
Option names are checked after ArgoCD-compatible quote and escape parsing;
header values and root paths containing the same text are preserved.

| Commands                                                                                                                      | Registered backend             |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `woodpecker`, `pr health`, `pr land`, `cf`, `edge`, `argocd`, `grafana`, `prom`, `loki`, `tempo`, `temporal`                  | 1Password service account      |
| `gsc` (`GSC_SERVICE_ACCOUNT_JSON`), `perf` (`GOOGLE_WEB_INSIGHTS_API_KEY`), `bing` (`BING_WEBMASTER_API_KEY`, `INDEXNOW_KEY`) | 1Password service account      |
| `talosctl`, `kube credential`, `aws credential`, `run`                                                                        | 1Password service account      |
| `discord` (default identities, `--as me`)                                                                                     | macOS Keychain / Windows DPAPI |
| `discord --as storm`                                                                                                          | 1Password service account      |
| `scout ops` (`SCOUT_OPERATIONS_TOKEN_BETA`, `SCOUT_OPERATIONS_TOKEN_PROD`)                                                    | 1Password service account      |
| `flags --machine` (`FLAGS_MACHINE_TOKEN`)                                                                                     | 1Password service account      |

The registry in `src/lib/credential-registry.ts` owns the variable names and
secret locators; `src/lib/credentials.ts` resolves them. Backend failures are errors; a missing Keychain secret does not
automatically fall through to 1Password. A config override selects a different
backend explicitly. Toolkit logs credential names and backends, never values.
The native Temporal CLI performs authentication, while toolkit supplies its
`TEMPORAL_API_KEY` for external addresses. Toolkit skips that credential lookup
when the effective address is the exact in-cluster service; an explicit
`--address` takes precedence over `TEMPORAL_ADDRESS` for this decision.

For the 1Password backend, `OP_SERVICE_ACCOUNT_TOKEN` wins. Otherwise, on
macOS toolkit reads the enrolled service account from Keychain, and on Windows
toolkit reads it from the CurrentUser DPAPI store under
`%LOCALAPPDATA%\toolkit\secrets\`, then invokes `op` with that token. The token
is passed only to that `op` child; toolkit never exports it into its own
environment, so no other child inherits it.

On Windows, enroll the 1Password service account token (or a workstation secret
such as Discord) interactively with PowerShell:

```powershell
pwsh scripts/onepassword/enroll-service-account.ps1
pwsh scripts/onepassword/enroll-workstation-secret.ps1 -Service <service> -Ref <op://vault/item/field>
```

Because DPAPI encrypts blobs to the Windows user rather than a code signature,
both the installed `~/.local/bin/toolkit.exe` binary and source runs share the
same DPAPI read cache under `%LOCALAPPDATA%\toolkit\secrets\toolkit-credential-cache\`
and per-reference lock directory under `%LOCALAPPDATA%\toolkit\credential-locks\`.
Never export `OP_SERVICE_ACCOUNT_TOKEN` in a shell profile.

The installed binary caches each service-account read in the login Keychain
(service `toolkit-credential-cache`, one item per `op://` reference keyed by
its SHA-256) for `credentialCacheTtlSeconds` (default one day; `0`
disables). The whole 1Password account shares one daily request budget
(1,000 on the current plan) across every host and agent, and an agent may call
kubectl or talosctl hundreds of times an hour; the cache keeps that to roughly
one read per credential per day. Concurrent callers that miss the cache take a
per-reference lock under `~/Library/Caches/toolkit/credential-locks`, so only
one of them reads. Cache hits are silent. After rotating a secret, run
`toolkit credentials flush [NAME...]`; otherwise the old value is served until
its entry expires.

Keychain items trust the binary that created them by its code signature, so
only the installed toolkit uses the cache, and `install:local` signs it with
the single "Developer ID Application" identity in the login Keychain
(identifier `red.sjer.toolkit`) and fails without one. An ad-hoc signature
changes on every build and would stall unattended agents on an access
prompt. A process that cannot use the cache, such as a `bun
packages/toolkit/src/index.ts` source run or a package importing
`@shepherdjerred/toolkit/lib/credentials.ts`, borrows the installed binary's
cache: it resolves each credential through
`~/.local/bin/toolkit run --env NAME -- printenv NAME`. Without an installed
binary it reads 1Password directly and warns that the read spends the shared
budget. If the command reports missing enrollment, use the repository's
existing setup from its root:

```bash
swift scripts/onepassword/enroll-service-account.swift
```

If a process runs in a macOS `Background` launchd session â€” for example a
direct SSH session over Tailscale SSH, or a process left behind by an ended SSH
login â€” `security list-keychains` shows only the System keychain. When this
Mac's `com.jerred.herdr-core` LaunchAgent is running in the GUI login session,
both `toolkit` and `scripts/onepassword/with-service-account.sh` delegate the
lookup into that GUI session through `~/.local/bin/herdr-core exec` without
auto-starting an SSH-born core. If no GUI core is reachable and the process
still reports that it cannot see the login Keychain, the enrollment is intact;
do not re-enroll. Run the command from the GUI login session (or ensure
`com.jerred.herdr-core` is running there) or replace an SSH-started holder.
A `could not be read from 1Password: â€¦` error quotes `op`'s reason instead; a
rate limit there means the shared budget is exhausted, not that enrollment is
missing, and the error names the exhausted budget and when it resets from
`op service-account ratelimit`.

Every resolution other than an ambient variable appends one JSON line to a
daily file, `~/.toolkit/logs/credential-reads-YYYY-MM-DD.jsonl` (UTC; files
older than 14 days are deleted): `ts`, `host`, `runtime` (`installed` or
`source`), `command` (the first two command words), `ppid`, `name`, `backend`
(`cache`, `delegated`, `service-account`, `config` or `keychain`; `null` on
failure) and `outcome` (`ok`, `rate-limited` or `error`). Values are never
logged. `scripts/onepassword/with-service-account.sh` appends a `wrapper` line
to the same file for each command it starts. A source run delegates only when
the installed binary resolves the name to the same `op://` reference (checked
with `toolkit credentials references --json`), and passes an explicit
`OP_SERVICE_ACCOUNT_TOKEN` to it. To see what spent the budget:

```bash
jq -r 'select(.backend == "service-account" or .backend == "config" or .backend == "wrapper") | [.host, .runtime, .command, .name] | @tsv' \
  ~/.toolkit/logs/credential-reads-*.jsonl | sort | uniq -c | sort -rn | head
```

Commands outside toolkit reuse the same Keychain credential by wrapping
`op run` or `op read` with `scripts/onepassword/with-service-account.sh`, so
homelab-vault references never wait for 1Password desktop approval. Packages
can also call `resolveCredentials` from `@shepherdjerred/toolkit/lib/credentials.ts`
before spawning subprocesses, as the Temporal Worker Deployment rollout does.

Outside macOS and Windows, supply `OP_SERVICE_ACCOUNT_TOKEN` through the existing secret
manager integration. For Discord, a missing credential error names the exact
workstation-secret enrollment command. Never paste tokens into chat,
CLI arguments, or the toolkit config file; the config stores locators only.

`ci` uses the registered `WOODPECKER_TOKEN` credential for the default
connection, unless `WOODPECKER_TOKEN` is supplied in the environment. The
credential broker can bootstrap its 1Password service account from
`OP_SERVICE_ACCOUNT_TOKEN` or the enrolled macOS Keychain credential. Custom
Woodpecker URLs or repository IDs require an explicit token. CI help and
argument validation run before credentials are resolved. GitHub access uses
`GH_TOKEN` or `gh auth token`.
Commands such as `gh`, `temporal`, and `tailscale` retain native authentication;
S3 workflows retain the AWS credential chain.

## Resource tending and Tailscale exposure

`toolkit tend` inspects and reaps orphaned local workstation and agent-host
resources across git worktrees, temporary PostgreSQL clusters and dead-owner
test databases, orphaned processes, high-port Tailscale Serve listeners,
managed Docker sandboxes, and aged temporary artifacts. It also shares the
files that are identical between a repository's worktrees. Runs are dry-run
by default; pass `--apply` to mutate.

```bash
toolkit tend status
toolkit tend retired-tools --json
toolkit tend run
toolkit tend run --apply --only worktrees,tailscale-serve
toolkit tend worktrees --summary
toolkit tend worktrees --verbose --worktree-min-age 3d
toolkit tend dedupe --summary
toolkit tend dedupe --worktree ~/.herdr/worktrees/monorepo/my-branch --apply
toolkit tend schedule install
toolkit tend lease list --json
toolkit tend lease wrap --kind process --target temporal-dev --ttl 2h -- bun run dev
toolkit expose http 3000 --ttl 4h
toolkit tend lease release <LEASE_ID>
```

`toolkit tend retired-tools` checks known retired workstation paths and launchers
on macOS and Windows. It reports present files and loaded launchers, including
inspection failures as `unknown`. The audit only reports findings.

State, leases, hysteresis counters, and append-only sweep events live under
`~/.toolkit/tend/` (overrideable in tests with `TOOLKIT_TEND_DIR`). Liveness
checks protect active Herdr terminals (`hc ls --json`), open OS process CWDs,
`~/.local/state/herdr-worktree/active/*.json`, and paths named in open Forum
notices scoped to `host/<thisHost>`. Any open `host/<thisHost>` Forum notice
with `databases` or `testing` in its scopes holds `postgres` and `processes`
sweeps automatically; failed Forum queries fail closed unless `--offline` is
passed.

Only one applied run works at a time, guarded by `~/.toolkit/tend/run.lock`.
A second `--apply` fails at once with "Another toolkit tend --apply run is
active". `--lock-wait <duration>` (on `tend run`, `tend worktrees` and
`tend dedupe`; for example `--lock-wait 15m`) makes it wait that long for the
first run to finish, checking once a second, and fail with the same message
and the time waited if it does not. A lock whose owner has died is taken over
immediately either way. Dry runs never take the lock and never wait. The daily
schedule does not wait; a per-worktree `tend dedupe --worktree <path> --apply`
started while it runs should.

Tailscale Serve sweeps never touch port `443` or root `/`, and unleased
high-port listeners require two consecutive unreachable sweeps before teardown
unless `--immediate-proxies` is passed. Docker sweeps skip cleanly when the
daemon is stopped and prune only anonymous dangling volumes (`docker volume
prune -f`), preserving named volumes.

`toolkit expose <http|tcp> <LOCAL_PORT>` selects a free high port in
`8400-8999` (never `443`), configures `tailscale serve --bg`, records a
`tailscale-serve` lease tied to the caller shell and terminal, and prints the
`<HOST>.tailnet-1a49.ts.net:<PORT>` address and `toolkit tend lease release`
teardown command.

### Worktree reaping

`toolkit tend worktrees` (and the `worktrees` surface of `tend run`) inspects
every linked worktree of each repository under `~/git` and never the main
checkout. The first matching row decides:

| #   | Condition                                                                                                                                                | Action                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| 1   | Directory missing, or git reports it `prunable`, and the worktree is not locked                                                                          | Prune the metadata          |
| 2   | Locked as `Herdr worktree pool` (or under `~/.herdr/worktrees/.pool`), locked by a Claude agent whose pid is alive, or locked for any other reason       | Keep                        |
| 3   | A live Herdr terminal, Herdr active file, process working directory, active lease, Forum notice path, or the caller's own working directory is inside it | Keep                        |
| 4   | Mid rebase, merge, cherry-pick, or bisect                                                                                                                | Keep                        |
| 5   | Its branch has an open pull request                                                                                                                      | Keep                        |
| 6   | Last activity is newer than `--worktree-min-age` (default `3d`)                                                                                          | Keep                        |
| 7   | Otherwise                                                                                                                                                | Remove, preserving all work |

Activity is the newest of the worktree directory, its `.git` file, `HEAD`,
the `HEAD` reflog, the last commit, and the files `git status` reports as
changed. Untracked files are listed one by one (`--untracked-files=all`),
because editing a file does not move the mtime of the directory it is in; for
a deleted path the nearest directory that still exists is read. The index is
not a signal: an ordinary `git status` rewrites it. The reaper itself runs
`git --no-optional-locks -c core.fsmonitor=false status`, so inspecting a
worktree neither rewrites its index nor starts an fsmonitor daemon.

Removal never discards work:

- **Uncommitted or untracked files** are committed to
  `refs/tend/rescue/<worktree-name>-<utc-timestamp>` first, as two commits on
  top of `HEAD`: what was staged, then the working tree. A file that was
  staged and then edited or restored therefore keeps both versions. Both
  trees come from a temporary copy of the index, so the worktree's own index
  is untouched. `.gitignore` is honored: ignored files (build output,
  `node_modules`, an ignored `.env`) are not saved.
- **A named branch with unmerged commits** is kept; only the worktree goes.
- **A detached `HEAD` with commits that are not on the default branch** gets
  a rescue ref at `HEAD`.
- **A branch that is fully merged** (no commits ahead of the default branch,
  or a merged pull request at that head) is deleted with the worktree, and
  only if it still points at the commit that was judged and no other
  worktree has checked it out in the meantime.

The decision is made at the start of a sweep and checked again when the
worktree's turn comes. A worktree whose `HEAD` moved or whose lock changed in
between is left alone, and a snapshotted worktree is read once more
immediately before the forced removal and kept if its files no longer match
what was saved; both show as `SKIPPED` with "changed during the sweep". An
edit that lands in the instant between that last read and the removal is the
one window that remains.

The reaper keeps a worktree whenever it cannot establish a fact:

- `hc ls --json` unavailable holds the whole surface, because a live Herdr
  session would be invisible.
- The liveness snapshot is taken once, and a sweep that removes worktrees can
  run for minutes, so `hc ls --json` is asked again immediately before each
  removal. A worktree a Herdr terminal has entered since is kept. If the
  query fails, that candidate is kept; the next candidate asks again, so a
  single failure does not hold the rest of the sweep. Both show as `SKIPPED`.
- When open pull requests cannot be listed (`gh` missing, unauthenticated, or
  returning something other than a JSON list), every branch worktree with
  commits ahead of the default branch is kept. Open pull requests are queried
  by state, separately from the recent-history window used to recognize
  merged branches, which can miss an old open pull request.
- A `git status` that fails or does not finish in 60 seconds keeps the
  worktree and says so.
- A snapshot or rescue ref that cannot be written keeps the worktree and
  reports the run as failed. An untracked nested git repository is one such
  case: a snapshot would record only a pointer to it. An index with unmerged
  entries is another, since its staged state cannot be written as a tree.
- A worktree with submodules (a `.gitmodules` file, or submodules already
  cloned into its git directory) is kept. Git removes such a worktree only
  when forced, and a forced removal deletes the submodules' files, which a
  snapshot of the outer repository does not contain.
- Only a Claude-agent lock whose process is gone is released: its pid is
  dead, or the pid is alive but started at a different time than the lock
  records, which means the number was reused. When either start time is
  missing or unreadable, a live pid keeps the lock. A differing start time
  is confirmed against the process as it is now, not only against the
  snapshot taken at the start of the sweep. Pool slots and locks with any
  other reason are never unlocked.

Every inspected worktree gets a decision with a reason. `--summary` prints the
per-reason keep counts, `--verbose` also lists each kept worktree, and `--json`
carries the records as `surfaces[].decisions`. Directories under
`~/.herdr/worktrees/<repo>` and `<repo>/.claude/worktrees` that git has no
worktree for are reported as warnings and left in place when they hold
anything; an empty one, which is what a removed worktree leaves behind, is
cleared by an applied sweep. Stale metadata is reported as removed only once
`git worktree list` no longer shows it.

Restore rescued work from the repository's main checkout:

```bash
git for-each-ref refs/tend/rescue                      # list rescue refs
git show --stat refs/tend/rescue/<name>                # working tree, against what was staged
git show --stat refs/tend/rescue/<name>^               # what was staged, against HEAD
git worktree add ../<name> refs/tend/rescue/<name>     # check the working tree out again
git show refs/tend/rescue/<name>^:<path>               # the staged version of one file
git update-ref -d refs/tend/rescue/<name>              # discard it for good
```

A rescue ref for a detached `HEAD` with nothing uncommitted points at that
commit itself.

### Worktree deduplication

Git writes every checkout fresh, so each worktree stores its own copy of files
that are byte-for-byte the same in the others. `toolkit tend dedupe` (and the
`dedupe` surface of `tend run`) replaces those copies with APFS copy-on-write
clones of one of them: the files keep their path, content, permissions and
modification time, and stop occupying the same blocks many times over. Nothing
is deleted and no worktree is removed. Editing a clone later copies only the
blocks that change and never touches the other worktrees.

```bash
toolkit tend dedupe --summary                    # dry run: files and bytes per worktree
toolkit tend dedupe --apply
toolkit tend dedupe --worktree <path> --apply    # one worktree, e.g. right after creating it
toolkit tend dedupe --worktree <path> --apply --no-refresh --lock-wait 15m
toolkit tend dedupe --dedupe-min-size 4k         # default 64k
```

`tend run` plans and applies dedupe with the other surfaces. `tend status`
shows it as skipped unless `--only` names it, because planning reads every
worktree's index and takes the better part of a minute.

A file in one worktree is replaced by a clone of the same path in another
only when all of this holds:

- both index entries are plain entries for a regular file with the same blob
  and mode (`git ls-files -s -v`; assume-unchanged and skip-worktree entries
  are left out, because `git status` does not report changes to them);
- in the worktree being changed, `git status` does not report the path as
  changed, the file has not been touched since before that worktree's index
  was read, and the index still lists the path the same way afterwards;
- the copy being cloned from still is that blob: before a copy is used it is
  hashed with `git hash-object` and its index entry is read again, because
  its worktree's index was read earlier in the run and the worktree may have
  switched commits since. A copy that no longer matches is passed over, and
  the next worktree with a matching copy takes its place;
- the path has no `filter`, `ident` or `working-tree-encoding` attribute in
  either worktree. With one of those, two worktrees can hold different bytes
  for the same blob and both be clean, so equal index entries prove nothing
  about the files;
- each file is exactly as long as its blob. Git's line-ending conversion
  only removes carriage returns on the way into the repository, so a clean
  file that is neither shorter nor longer than its blob is that blob, byte
  for byte. A file checked out with CRLF endings, or one holding CRLFs that
  git normalizes away, is a different length and is left alone, whatever
  `core.autocrlf` and `core.eol` say in either worktree. Two files with
  different line endings that are both clean against one blob can therefore
  never both qualify;
- the file being replaced is plain and nobody's but this run's to replace:
  not open or mapped in any process, not hard-linked elsewhere, owned by the
  current user, in the group of its worktree's top directory, and without
  BSD file flags or extended attributes of its own (macOS's
  `com.apple.provenance` aside). The copy being cloned from must be free of
  flags and such attributes too, because a clone carries them along;
- the worktree's configuration lets `git status` notice edits: with
  `core.trustctime` false, `core.checkStat=minimal` or `core.ignoreStat` true
  the worktree is skipped. The booleans are read through git itself, so
  `0`, `no` and `off` count as false. Worktrees can carry their own
  configuration, so each is asked;
- neither worktree is mid rebase, merge, cherry-pick or bisect, and the one
  being changed is not named by an open Forum notice for this host;
- both are regular files, at least `--dedupe-min-size`, on the same device.

A file's own permission bits are kept, so `core.fileMode=false` and a mode
that differs from the other copy's change nothing. Sparse-checkout entries
are skip-worktree and are never candidates. A tracked directory that a
symlink has replaced reads as changed to `git status`, so nothing behind the
symlink is touched.

Files left alone are counted in the report, per worktree and for the run, by
reason: normalized or filtered, in use or not plain, and the copy to clone
from having changed. The "in use or not plain" warning says how many files
fell under each cause (hard-linked, another user's, another group's, file
flags, extended attributes, open in a process, a marked copy to clone from,
a clone that did not match), and each worktree's `metadata` carries the same
split as `protectedOpen`, `protectedHardLinked` and so on.

A dry run makes every check an applied run makes, short of cloning, so the
files it plans are the files `--apply` shares. The applied summary holds the
run to that plan: `shared 1756 of 1756 planned file(s)`. A planned file that
was not shared stays in the count, and its worktree's line says why.

The clone source is the main checkout's copy when it qualifies, otherwise the
first worktree whose copy does. `--worktree` limits which worktree has files
replaced; every worktree still lends its copies. Worktrees with live sessions
are included: the checks above and the last-moment check below are the
protection, not liveness.

Each replacement clones the source into `tend-dedupe/` inside that worktree's
own git directory, gives the clone the target's permissions and times, checks
once more that neither file changed, and renames the clone over the target.
The clone is staged there, not beside the target, because git never reports
anything under a git directory: a session running `git status`, or staging
everything in the worktree, cannot pick up a half-finished clone. A new file
is in the group of the directory it is made in, so the staging directory has
to be in the worktree's group for a clone to be the equal of the file it
replaces. A git directory often is not: a worktree under `/tmp` is in group
`wheel`, its git directory under the home directory in `staff`, and `chown`
only gives a file to a group the user belongs to. The staging directory is
then made, empty, as `.tend-dedupe-<pid>` in the worktree's top directory,
where it gets the right group, and moved into the git directory before
anything is cloned into it; git does not report empty directories. A worktree
whose git directory is on a different volume than its files is skipped, since
the rename would not be atomic. The directory's own times are then put back,
because the reaper and build tools read directory mtimes as activity. A file
that changed in between is left alone and counted, and so is a clone that
does not come out with the target's size, owner and group.

Replaced files have new inodes, so git treats them as possibly changed until
it re-reads them. `git update-index -q --refresh` does that once per worktree,
so the job, not the next interactive `git status`, pays for it. The refresh
holds `index.lock` while it hashes, and a `git add` or `git commit` in that
worktree would fail meanwhile, so it only runs where nobody is working: a
worktree with a live Herdr terminal, Herdr active file, process working
directory, the caller's own working directory, or a live Claude-agent lock is
left for that session's own next `git status`, which re-reads the files once
with no lock conflict. `--no-refresh` skips the refresh everywhere; use it for
a worktree that was just created, whose session may not be visible yet. Each
worktree reports whether its index was refreshed, left to a live session,
skipped by the flag, or could not be refreshed, and the summary line counts
them.

These limits are accepted:

- An edit that lands in the instant between the last check and the rename is
  lost, as is a write through a file descriptor a process opens after the
  open-file check; closing that window would need a lock no editor honors.
- Each replacement is a rename, so file watchers in a live worktree see one
  burst of change events the first time its files are shared.
- A replaced file has a new inode and change time. Its modification time is
  kept to the microsecond, not the nanosecond. Tools that go by inode or
  ctime, backup software among them, see it as changed once.
- The clone carries the source file's `com.apple.provenance` attribute, not
  the replaced file's, and an access control list on the replaced file is
  not carried over. Access control lists are not looked at.
- Files checked out with CRLF line endings are never shared, even with each
  other.

Which files are already clones is remembered per worktree under
`~/.toolkit/tend/dedupe/`, so a later pass leaves them alone. A record holds
while the file keeps the inode, size and change time it had right after it
was replaced, and while the copy it was cloned from is still the same file
with the same change time. A tool that rewrites either one in place, even
with the same bytes, gives it blocks of its own again; the changed time makes
the file a candidate once more, as does another worktree's copy becoming the
one to clone from. That directory is a rebuildable cache: losing it, or a
change to what it records, costs one repeat pass.

The surface runs on macOS only and reports itself skipped elsewhere. A volume
that cannot clone is reported and nothing on it is replaced; there is no
fallback to copying. A failed Forum notice query holds it, as it holds the
reaper.

### Daily schedule

`toolkit tend schedule install` loads the per-user macOS LaunchAgent
`com.jerred.toolkit-tend`, which runs
`toolkit tend run --apply --only worktrees,dedupe` daily at 04:30 local time
with `~/.local/bin` and Homebrew on `PATH` (for `hc` and `gh`) and logs to
`~/.toolkit/tend/logs/`. The reaper runs first and dedupe then shares what is
identical between the worktrees that are left. Installing changes nothing: the
agent does not run at load, so the first run is the next 04:30. The schedule
is a calendar time rather than an interval because launchd drops an interval
firing that falls while the machine sleeps, and runs a missed calendar firing
at the next wake. To sweep by hand, read the candidates from the dry run and
then apply:

```bash
toolkit tend worktrees --verbose   # dry run: candidates and kept worktrees
toolkit tend worktrees --apply
toolkit tend dedupe --summary      # dry run: files and bytes per worktree
toolkit tend dedupe --apply
```

`schedule status` reports whether the plist exists and is loaded;
`schedule uninstall` unloads and removes it. When `TOOLKIT_TEND_DIR` is set at
install time, the job carries it, so its lock, leases and events stay with
its logs.

launchd starts the job with none of the installing shell's environment, so
the job is also told which `gh` configuration to use. The reaper asks `gh`
which branches have pull requests, and when `gh` has no valid login it keeps
every branch worktree with commits ahead: a job left on a stale default
login would run daily and never reap a merged branch. At install time the
job gets `GH_CONFIG_DIR` from the installing shell when that is set;
otherwise `~/.config/gh-agent` when it holds a login (`hosts.yml`);
otherwise nothing, and `gh` uses its default. Only the directory's path is
written to the plist, never a token: `GH_TOKEN` and its kin are not carried.
`schedule install` prints the directory it chose, and `schedule status`
prints the one the installed job carries. Reinstall after moving the login.
A sweep whose `gh` is not logged in says so in its warnings (`gh is not
authenticated: ...`), apart from other `gh` failures.

This is a host LaunchAgent rather than a Temporal Schedule on purpose.
Scheduled work in this repository normally belongs to Temporal, but this job
acts on one workstation's local filesystem and needs that login session's
Herdr terminals, process list, and `gh` credentials; a cluster worker can
reach none of them.

## Web insights, search, edge & performance

Seven commands cover public site discovery, edge/AI-crawler telemetry, Core Web Vitals, Lighthouse, SEO/AI-readiness audits, unified cross-source diagnosis, and a single-boot local site quality battery. All validate `--help` and CLI arguments before lazily resolving credentials.

### Google Search Console (`toolkit gsc`)

Read-only (`webmasters.readonly`) queries backed by `GSC_SERVICE_ACCOUNT_JSON` (minted into 1Password item `toolkit-google-web-insights` by the `google` OpenTofu stack; add the output service account email as a Restricted user on each Search Console property).

```bash
toolkit gsc sites [--json]
toolkit gsc query --site sjer.red [--since 28d | --start YYYY-MM-DD --end YYYY-MM-DD] \
  [--dimensions query,page] [--filter query~minecraft] [--type web] [--state final|all] [--limit 50] [--json]
toolkit gsc inspect --site sjer.red https://sjer.red/ [--lang en-US] [--json]
toolkit gsc sitemaps --site sjer.red [feedpath] [--json]
```

### Bing Webmaster Tools & IndexNow (`toolkit bing`)

Backed by `BING_WEBMASTER_API_KEY` and `INDEXNOW_KEY` (stored in 1Password item `toolkit-bing-webmaster`, section `credentials`). `indexnow` verifies `https://<host>/<key>.txt` returns HTTP `200` with matching content before posting unless `--skip-verify` is passed.

```bash
toolkit bing sites [--json]
toolkit bing queries --site sjer.red [--limit 50] [--json]
toolkit bing pages --site sjer.red [--limit 50] [--json]
toolkit bing traffic --site sjer.red [--limit 30] [--json]
toolkit bing crawl --site sjer.red [--limit 30] [--json]
toolkit bing issues --site sjer.red [--limit 50] [--json]
toolkit bing sitemaps --site sjer.red [--json]
toolkit bing url-info --site sjer.red https://sjer.red/ [--json]
toolkit bing indexnow <url...> [--key <key>] [--dry-run] [--json]
toolkit bing indexnow --sitemap https://sjer.red/sitemap-index.xml [--dry-run] [--json]
```

### Cloudflare Edge Analytics (`toolkit edge`)

Reuses `CF_API_TOKEN` across Free-plan Cloudflare REST and GraphQL Analytics datasets without shadowing the `toolkit cf` passthrough. Pass `--host` on shared zones (such as `sjer.red`) to separate public sites from homelab subdomains.

```bash
toolkit edge zones [--json]
toolkit edge summary --zone sjer.red [--since 7d|30d] [--json]
toolkit edge hosts --zone sjer.red [--since 24h|7d] [--limit 25] [--json]
toolkit edge paths --zone sjer.red [--host sjer.red] [--since 24h] [--status 4xx|5xx|404|530] [--limit 25] [--json]
toolkit edge statuses --zone sjer.red [--host sjer.red] [--since 24h] [--json]
toolkit edge bots --zone sjer.red [--host sjer.red] [--since 24h] [--category ai-search|ai-training|search|all] [--paths] [--settings] [--json]
toolkit edge rum [--site statically-typed.com] [--since 24h|7d] [--json]
toolkit edge dns --zone sjer.red [--since 24h|7d] [--rcode NXDOMAIN|SERVFAIL] [--limit 25] [--json]
toolkit edge r2 [--bucket jerred-archives] [--since 24h|7d] [--json]
toolkit edge speed --zone sjer.red [--json]
```

### Performance, Core Web Vitals & Local Lighthouse (`toolkit perf`)

Hosted queries (`psi`, `cwv`, `history`) use `GOOGLE_WEB_INSIGHTS_API_KEY`; `local` needs no credentials and runs workspace-pinned `lighthouse` via Node against local Chrome. For workspace aliases (`sjer-red`, `ts-mc-docs`, `landing-pages`, `docs-wiki`, `glitter-boys`, `scout-marketing`, etc.), `local` builds and serves `preview` on an isolated free port by default (`--dev` opts into the dev server).

```bash
toolkit perf psi https://sjer.red/ [--strategy mobile|desktop] [--categories performance,accessibility,best-practices,seo] [--json]
toolkit perf cwv https://sjer.red/ [--origin] [--form-factor phone|desktop|tablet|all] [--fallback-origin] [--json]
toolkit perf history https://sjer.red/ [--origin] [--form-factor phone|desktop|tablet|all] [--weeks 25] [--fallback-origin] [--json]
toolkit perf local sjer-red / [--preset mobile|desktop] [--dev] [--html /tmp/lh.html] [--min-score performance=90,seo=95] [--json]
```

### SEO, AI-Readiness & Sitemap Auditor (`toolkit seo`)

Zero-credential audit of `robots.txt` per-bot AI policy (search engines vs AI search/citation fetchers vs AI training crawlers), `/llms.txt` & `/llms-full.txt` (+ up to 20 same-origin markdown links), recursive sitemaps, HTTP status/redirects, `<title>`, meta description, canonicals, accidental `noindex`, OpenGraph tags + live `og:image` checks, JSON-LD schema/required-field/image validation, and bounded internal broken-link & multi-hop redirect checking against a live URL or a workspace package alias.

```bash
toolkit seo check https://sjer.red [--limit 100] [--max-links 50] [--no-links] [--no-ai] [--concurrency 8] [--strict] [--json]
toolkit seo check sjer-red [--route /] [--limit 25] [--dev] [--strict] [--json]
```

### Unified Cross-Source Diagnosis (`toolkit insights`)

Joins Google Search Console (totals, top queries, striking-distance pos 5â€“20 queries, sitemap status), Bing Webmaster Tools (`traffic`, `crawl`, `issues`, `sitemaps`), Cloudflare Edge (`summary`, host-scoped `statuses`, per-AI-bot error rates), first-party Analytics (`overview` + `ai-referrals`), and a live `seo check` concurrently with graceful per-section degradation.

```bash
toolkit insights report sjer.red [--days 28] [--skip-seo] [--analytics-url <url>] [--json]
toolkit insights report docs.ts-mc.net --days 14
```

### Local Site Quality Battery (`toolkit audit`)

Zero-credential single-boot local audit combining **axe-core WCAG 2.2 AA** (`wcag2a..wcag22aa`, excluding `astro-dev-toolbar`), **local Lighthouse**, enhanced **`seo check`**, and **`check-built-site-health.ts`** (automatically run for local static packages in preview mode with `validateDist: true`). Local workspace aliases include `sjer-red`, `glitter-boys`, `scout-marketing`, `ts-mc-docs`, `docs-wiki`, `landing-pages`, `cooklang-rich-preview`, `cross-compilers-site`, `statically-typed`, `better-skill-capped`, `resume`, and `webring`.

```bash
toolkit audit glitter-boys [--routes /,/about] [--max-routes 5] [--viewport desktop|mobile|both] [--color-scheme light|dark|both]
toolkit audit sjer-red --preset both --min-score performance=90,accessibility=95,seo=95 --fail-on serious
toolkit audit https://sjer.red/ --skip-site-health [--json]
```

## Pinterest Ads (`toolkit pinterest`)

`toolkit pinterest` provides full read/write access to Pinterest API v5 (`api.pinterest.com/v5`, or `api-sandbox.pinterest.com/v5` with `--sandbox`) using credentials brokered from the Homelab 1Password item `pinterest-ads-api` (`PINTEREST_CLIENT_ID`, `PINTEREST_CLIENT_SECRET`, `PINTEREST_REFRESH_TOKEN`, and/or `PINTEREST_ACCESS_TOKEN`). The default ad account is `549768245877` (overridable via `--account` or `PINTEREST_AD_ACCOUNT_ID`).

Campaign and ad-group writes enforce a **$10.00/day combined active daily budget cap** across all `ACTIVE` campaigns and `ACTIVE` `DAILY` ad groups (and refuse activating uncapped entities); every write command supports `--dry-run`.

```bash
toolkit pinterest auth --save-op
toolkit pinterest accounts
toolkit pinterest budget
toolkit pinterest overview --since 30d
toolkit pinterest campaigns [list|create|update|pause|enable]
toolkit pinterest ad-groups [list --targeting|create|update|pause|enable]
toolkit pinterest ads [list --with-pins|create|update|pause|enable]
toolkit pinterest pin [get|create --board <id> --image <path.png>|update|delete]
toolkit pinterest boards [list|pins <boardId>|create|update]
toolkit pinterest analytics --level ad --since 14d --granularity TOTAL
toolkit pinterest targeting --level account --by PLACEMENT,AGE_BUCKET,GENDER --since 30d
toolkit pinterest audiences [list|create|update]
toolkit pinterest tags
toolkit pinterest keywords --parent <id>
toolkit pinterest api <GET|POST|PATCH|DELETE> <v5-path> [--file <json>|--input-json <json>]
```

## LLM gateway proxy (`toolkit llm proxy`)

`toolkit llm proxy` manages opt-in routing of coding-agent CLIs (`claude`, `codex`, `grok` or its alias `agent`, `agy`, `muse`) and API CLIs (`ant`, `browser-use`) through the homelab LLM gateway forward proxy and syncs its CA certificate cross-platform (macOS, Linux, Windows). It requires no credentials.

```bash
toolkit llm proxy sync-ca [--url https://llm-gateway.tailnet-1a49.ts.net] [--json]
toolkit llm proxy enable [--proxy-url http://llm-proxy.tailnet-1a49.ts.net:8080] [--admin-url https://llm-gateway.tailnet-1a49.ts.net] [--json]
toolkit llm proxy disable [--json]
toolkit llm proxy status [--json]
toolkit llm proxy env <cli> [--format sh|fish|powershell|cmd|json] [--launch-id <id>] [--terminal-id <id>] [--agent-key <key>]
```

State lives under `~/.toolkit/llm-gateway/`: `config.json` (`enabled`, `proxyUrl`, `adminUrl`), `ca.pem` (the gateway CA), and `ca-bundle.pem` (OS system root certificates plus `ca.pem`). `sync-ca` fetches `${adminUrl}/ca.pem`, validates PEM certificate boundaries, writes `ca.pem`, and builds `ca-bundle.pem` from macOS `SystemRootCertificates.keychain`, Linux `/etc/ssl/certs/ca-certificates.crt` (or `/etc/pki/tls/certs/ca-bundle.crt`), or Windows `Cert:\LocalMachine\Root`.

`proxy env` emits `HTTPS_PROXY`, `https_proxy`, `HTTP_PROXY`, `http_proxy`, `NO_PROXY=localhost,127.0.0.1,::1,.tailnet-1a49.ts.net`, and `no_proxy`. It also sets the CLI's CA trust variables: Claude uses `NODE_EXTRA_CA_CERTS`, Codex uses `CODEX_CA_CERTIFICATE`, and Grok, Antigravity, Muse, `ant`, and `browser-use` use `SSL_CERT_FILE` and `REQUESTS_CA_BUNDLE` pointing to `ca-bundle.pem`. `ant` is the exception on macOS and Windows; see below. Grok also gets `GROK_EXTRA_CA_BUNDLE` and `NODE_EXTRA_CA_CERTS`; `ant` and `browser-use` also get `CURL_CA_BUNDLE` and `NODE_EXTRA_CA_CERTS`.

**Coverage gap: `ant` goes direct on macOS and Windows.** It is built with Go 1.26, and Go honors `SSL_CERT_FILE` on those platforms only [from 1.27](https://go.dev/doc/go1.27), so it rejects the gateway's certificate. Pointing its base URL at the gateway's `/anthropic` route does not work either: that route accepts only `gw_` virtual keys and replaces the caller's credential. `proxy env ant` therefore emits nothing there, or, inside a proxied agent session, only a `NO_PROXY` that exempts `api.anthropic.com`. `toolkit llm proxy status` lists the gap. Remove it from `directCliReason` once `go version "$(which ant)"` reports 1.27 or later and a proxied call succeeds.

After a successful `sync-ca`, toolkit posts a fleet heartbeat (host, toolkit version, proxy state, CA expiry, installed CLIs) to `${adminUrl}/internal/v1/fleet/heartbeat`. It uses `LLM_GATEWAY_FLEET_HEARTBEAT_TOKEN`, which opens no other gateway route. That token and the admin token go only to `https://llm-gateway.tailnet-1a49.ts.net` and never follow a redirect; with any other `--url` or configured `adminUrl` the heartbeat is skipped, and `toolkit llm quotas` fails with an error that names the refused origin. It is best effort: a missing token, an HTTP error, or more than five seconds never fails the sync.

`toolkit agent daemon run` sends the same heartbeat when it starts and then about once an hour, so Hub can tell when a workstation goes silent. Recurring work normally belongs in Temporal, but a Temporal worker cannot see a workstation's `PATH`, proxy settings or CA file. The report therefore comes from the loop that the daemon already runs, not from a timer of its own. It runs beside the loop, cannot delay or stop it, and is abandoned after two minutes. After a `401` it drops the cached token, reads it again and retries once, so a rotation does not silence the host. The daemon logs a failure once, when it starts or changes, and logs the recovery. The token is read with the 1Password service account only, so no approval prompt can open.

Each proxy variable carries the device's short hostname, normalized to `[a-z0-9-]`, as the URL's username (`http://desktop:x@llm-proxy.tailnet-1a49.ts.net:8080`). The gateway records that username as the trace's `caller_host`. Python's `urllib` and `requests` need the placeholder password to send `Proxy-Authorization`. A proxy URL with a username passes through unchanged, and `config.json` stores the untagged URL.

When the proxy is disabled and `LLM_GATEWAY_PROXY_URL` is unset, `proxy env` emits nothing (`{}` for `--format json`) and exits 0. When enabled with a missing CA file, it exits 1 with remediation instructions. Setting `LLM_GATEWAY_PROXY_URL` enables proxy env generation for a single shell or command without editing `config.json`. The agent shell wrappers (`agent-exec`, PowerShell `Invoke-AgentCli`, and Windows MSYS2 fish `__agent_exec`) activate automatically when `config.json` is enabled or `LLM_GATEWAY_PROXY_URL` is set.

## LLM gateway virtual keys (`toolkit llm keys`)

`toolkit llm keys` compares the keys and budgets declared in [`packages/llm-policy`](../llm-policy/README.md) with the live gateway, and makes the live ones match.

```bash
toolkit llm keys [plan] [--only <name>]... [--json]
toolkit llm keys reconcile [--only <name>]...
toolkit llm keys reconcile --prune [--confirm <code>]
```

When the gateway is busy, reading the live keys and budgets is tried again a few
times. If a list still cannot be read in full, the command stops before it
changes anything.

`plan` only reads. `reconcile` creates and updates. It lists keys and budgets that are not declared and leaves them alone. `reconcile --prune` prints the exact list of what is not declared, with a code, and `--confirm <code>` deletes that list. The code is refused if the list has changed. Keys that the declaration lists under `legacyKeys` are named with their reason and never deleted.

A new key's secret goes from the gateway's answer to a new 1Password item through a pipe, and is never printed. If that write fails, the key is disabled and the command says what to delete before the next attempt. `reconcile` also names each live declared key that has no 1Password item. Creating a key needs macOS or Linux, because `op` reads an item only from a real pipe.

The admin token (`LLM_GATEWAY_ADMIN_TOKEN`) is sent only to `https://llm-gateway.tailnet-1a49.ts.net`.

## Configuration

Toolkit behavior settings resolve `environment -> ~/.toolkit/config.toml ->
default`. An explicit value stops resolution, including `false`; an invalid
value or unparseable file is an error, not a fallback.

| Key (env / TOML path)                                           | Default                                           |
| --------------------------------------------------------------- | ------------------------------------------------- |
| `OPS_DASHBOARD_URL` / `ops.dashboard.url`                       | `https://hub.tailnet-1a49.ts.net`                 |
| `ARTIFACTS_URL` / `artifacts.url`                               | `https://artifacts.tailnet-1a49.ts.net`           |
| `INCIDENT_SPAWNER` / `incident.spawner`                         | `herdr-new-worktree` (incident commander spawner) |
| `CREDENTIAL_CACHE_TTL_SECONDS` / `credential.cache.ttl.seconds` | `86400` (`0` disables the Keychain read cache)    |

## Environment variables

Toolkit-owned workflows use these variables. The credential broker supplies
registered token variables automatically; native authentication and AWS
profiles remain owned by their respective clients.

| Variable                  | Purpose                                     |
| ------------------------- | ------------------------------------------- |
| `ALERT_DASHBOARD_URL`     | Hub URL; defaults to the `hub` tailnet host |
| `ERRORS_URL`              | Errors console URL                          |
| `DISCORD_BOT_TOKEN`       | Bot identity for `discord daemon start`     |
| `DISCORD_USER_TOKEN`      | Userbot identity for `discord daemon start` |
| `DISCORD_STORM_BOT_TOKEN` | Bot token for `discord --as storm`          |
| `DISCORD_ME_USER_TOKEN`   | User token for `discord --as me`            |

## Development

```bash
bun run typecheck
bun run lint
bun run test
bun run build
bun run test:integration
```

`src/index.ts` separates platform passthroughs from monorepo workflow routers.
The typed passthrough registry and subprocess runner live in
`src/lib/passthrough.ts`; service-specific workflow code lives under
`src/commands/` and `src/lib/`. Unix passthroughs replace the process with
`execve`; Windows starts a child with inherited console streams and returns its
exit code.
