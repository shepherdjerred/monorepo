# @shepherdjerred/temporal

### Activity failure reports

Every production worker Deployment sets `BUGSINK_DSN` and opens egress to
Errors ingest; the homelab fleet policy test fails when a rendered worker does
not. A production worker without a DSN still starts and logs an error.

The Activity interceptor reports once per exhausted Activity: on the last
attempt, on attempt 3 when attempts are unlimited, or at once for a
non-retryable failure. Cancellations, including those from a worker shutdown,
and time-outs the server records are not reported. Errors groups a report by
Activity, `ApplicationFailure.type` and, for a media wrapper, the class or code
of the error it replaced. Media wrappers log that class, code and the stack's
code locations on every attempt (`Media Activity attempt failed`). Messages are
never logged or reported there, because they can hold URLs, tokens and titles. A
failed schema check also logs the paths of up to five rejected fields. Array
positions become `[]`. Owner-typed tags and keys not shaped like a field name
become `*`.

### Outages of first-party services

A scheduled job whose Activity is safe to repeat uses
`FIRST_PARTY_OUTAGE_RETRY` (`src/workflows/infra/first-party-retry.ts`): six
attempts over 95 seconds, enough for a routine pod restart, bounded by the
Schedule's execution timeout so no later tick is skipped. Jobs that tick
every minute or two keep a short budget, because their next tick is the better
retry. `check:reliability-safety` rejects a scheduled proxy whose backoff alone
cannot fit its deadline.

### Workflow task failures

Workflow code runs in Temporal's deterministic sandbox. Worker activity
interceptors report activity failures to Errors, but do not observe workflow
activation failures. The SDK's workflow interceptors wrap workflow and handler
calls, not every activation or replay failure; its worker activation methods
are protected rather than a supported interception API. Sinks can export
observations without returning a value to workflow code, but calls are
best-effort and may repeat when a task fails or times out. They therefore do
not provide complete or deduplicated workflow-task error reporting inside
workflow code.

Instead, the `pollWorkflowFailures` maintenance activity inspects bounded
Visibility and History outside the workflow sandbox
(`packages/temporal/src/activities/maintenance/workflow-failure/workflow-task-failures.ts`).
It scans `Running` executions (and already-fetched `TIMED_OUT` histories) with
per-run page, inspection, and report caps plus rotating/retry cursor recovery, filters benign concurrency/sticky-cache retries
(`UNHANDLED_COMMAND`, `UNHANDLED_UPDATE`, `RESET_STICKY_TASK_QUEUE`, and
sticky `SCHEDULE_TO_START` task timeouts), and forwards one
`event_id`-deduplicated report per execution (`temporalNamespace`,
`workflowType`, `workflowId`, `runId`, `taskQueue`, `cause`) to `errors/prod`
via `prepareWorkerError`, which keeps details and removes only credentials.

Prometheus also monitors these failures independently of Errors:
`TemporalWorkflowTaskFailing` covers workflow task execution failures and
`TemporalWorkflowNondeterministic` covers nondeterministic replay. Inspect
the workflow history and worker logs when either alert fires.

### Delivery execution

Delivery stores release selections, immutable version sets, and audit evidence
in PostgreSQL. `deliveryDeploymentWorkflow` executes on `delivery-workflows`;
ordinary deployment Activities use the isolated `delivery` queue and worker role.
Platform and control-plane effects use the separate `delivery-platform` role.
Delivery orchestration uses the credentialless `delivery-workflows` role and
`delivery-workflows` queue in the independent control-plane Application. The
central/business `monorepo-workflows` and Scout queues remain separate.
The API and executor share the Delivery contract. Workflow IDs use the shared
`deliveryWorkflowId` helper so an acknowledged outbox row always identifies the
execution actually submitted.

Long Delivery effect Activities retain heartbeats and cancellation with a
five-minute heartbeat deadline. This tolerates a brief restart of the single
Temporal server while preserving the existing one-attempt mutation policy and
all native completion and acceptance checks.

Arcade's owned Argo sync may prune only its five retired Mario Kart/Pokebot
hostname objects. The executor verifies their absence in the frozen chart,
exact live UIDs and Argo tracking, and unchanged Application selection before
using the guarded sync command. Any other obsolete resource, including a PVC,
fails the release. Deploy this executor before selecting the hostname-removal
chart; root reconciliation preserves delegated Arcade selection.

Hub's (`alert-dashboard`, environment `ops-dashboard/prod`) owned Argo sync
may prune only its retired `alerts` and `ops` Tailscale Ingresses, through the
same retired-route check on both the v1 release and the model `sync` step. The
`hub` Ingress and the alert ledger's PVC are never candidates; any other
obsolete resource fails the release. Deploy this executor before selecting the
chart that drops those two Ingresses, or the sync leaves them live and the
Application OutOfSync with prune pending.

The Media cutover's owned Argo sync can prune only its seven legacy Tailscale
Ingresses. The frozen chart must stop the nine legacy writers and route Seerr
to Media. The guarded sync rechecks the Application UID, exact source, and
obsolete resource UIDs before submitting the operation. Acceptance requires
the owned operation to settle Synced and Healthy with the legacy Ingresses
gone from the refreshed managed inventory. Deploy this executor before
selecting the Media cutover chart.

Credential grooming uses the same guarded owned sync for the retired Recyclarr,
ChartMuseum CI and Minecraft provider `OnePasswordItem` bindings. It requires
their exact canonical replacements in the frozen chart and rechecks native
UIDs, item paths, Argo ownership and the Application source. Other obsolete
resources block pruning. Keep the 1Password items active until old consumers
have drained and the bindings and their generated Kubernetes Secrets are gone;
then archive the items without revoking credentials.

Those prune-capable guards (retired routes, Forum release Jobs, credential
grooming, and worker host retirement) also allow pruning inert
`enforcement-staging-<namespace>` `NetworkPolicy` objects (`enforced` stage,
`homelab.sjer.red/enforcement-staging: never` pod selector)
omitted after the staging-policy removal; open or pod-selecting policies remain
refused.

Any other Application's owned sync prunes such a policy in its destination
namespace when it is the only obsolete resource
(`network-policy/enforcement-staging-sync-prune.ts`). Cached inventory only
rules out non-candidates. The rule hard-refreshes candidate Applications before
proving the obsolete inventory, then re-reads the inventory and Application
inside the proof and requires both unchanged. An omitted v1 namespace comes
from the verified Application destination. Because it runs for every release,
it never refuses one: another
obsolete object, a failed proof, or a changed Application leaves the policy
prune-pending and the sync unpruned.

A pre-sync guard that refuses after the sync stage is recorded (a fence, or a
prune decision that refuses unrelated or storage pruning) no longer leaves the
deployment recovery-required. The step reads the Application back, proves its
request never reached an operation (none pending, the recorded operation is
another request's and quiescent, a synced history entry exists), restores the
`spec.source` apply-safety wrote to that history entry, and records the sync
stage `failed` (`DeliverySyncGuardRefused`). If the proof or the restore fails,
the stage stays running and recovery decides as before (D5).

The `delivery-dispatch` Schedule qualifies published builds against their exact
terminal CI execution, reconciles automatic environment selections, and submits
unacknowledged outbox rows. It starts paused until the service, executor
credentials, and compatible Workflow workers are available. A lost start
response is inspected by stable Workflow identity before acknowledging the row.
Paused or occupied environments remain in a durable Workflow admission wait.

A self-hosted service's model deployment hands off after its steps apply (D8):
the executor marks it handed off and stops without accepting it. The next
dispatch tick starts its one successor, `deliveryHandoffWorkflow` with ID
`deliverySuccessorWorkflowId`, instead of treating the closed Workflow as an
orphan. The successor claims the marker before anything else, then verifies
acceptance and finishes. A refused claim changes nothing; an unverified
successor finishes recovery-required with the locks and barrier held.

The sync that applies a self-hosted change can replace the Delivery worker
running it. When the 15-second drain ends before the sync settles, the SDK
cancels that Activity with `WORKER_SHUTDOWN`, which kills the guarded Argo
command; while the lease is still held `runDeliveryModelStep` returns `{
waiting: false, executorReplaced: true }` with its stage left `running` instead
of failing the Activity, and the Workflow renews the lease and runs the same
step on the replacement worker (histories that recorded the earlier
`DeliveryExecutorReplaced` Activity failure continue to replay identically).
Because the request already reached the Application, that attempt only reads it
back (or adopts the live matching operation through the guarded command) and
settles the stage, so the deployment hands off instead of ending
recovery-required. A Failed owned operation, a refused or failed guarded
command, a lost lease, a requested cancellation, an ordinary deployment, and a
fourth consecutive replacement of one step still fail as before. The
classification runs on the outgoing worker.

`scripts/rollout/delivery-settlement-recovery.ts` provides independent result
settlement when an unavailable executor cannot finish its recorded result.
Its required arguments are `--deployment`, `--run`, `--activity`, `--url`, and
`--mode preview|execute`, with explicit `TEMPORAL_ADDRESS`/`TEMPORAL_TLS` bootstrap.
It requires paused, drained dispatch and runs only the canonical `finishDelivery`
Activity on a private, resumable queue bound to the original run and inputs.
It preserves the recorded outcome and quarantine. Successful inputs must exactly
match completed acceptance Activities in the same history, and the canonical
API acceptance checks still run. Native recovery remains a separate operation.

Dispatch repair also inspects submitted requests and records a failed request
when its Workflow closed before settlement; ambiguous external stages retain
their target lock.

Licensed forum acquisition is qualified independently of CI availability. The API
reads exact private bytes against the neutral dependency policy at the original
producer commit; genuine CI later retains that qualified artifact. The dispatcher
also starts `deliveryForumBaselineWorkflow` for explicit admin intents. It only
requests API-owned native observations and records an immutable failure or original
baseline. The first upgrade freezes that baseline and rechecks the original before
candidate source selection; subsequent upgrades use accepted application provenance.
Neither baseline nor ordinary rollback can reverse database migrations.
Forum's original guarded sync prunes only independently verified terminal prior
release Jobs omitted by the exact selected chart. Active, foreign, hook or
unrelated resources refuse pruning. Completed release journals and backup
manifests remain on their existing storage; acceptance still requires genuine
Synced/Healthy status and the same original owned operation.

The Argo adapter verifies published chart bytes, selects exact source fields
with optimistic concurrency, and invokes the existing guarded `sync-managed`
command. `sync-managed` asks ArgoCD to retry its own failed operation up to
three times with backoff, so a transient Kubernetes API failure inside ArgoCD
finishes the same owned operation (same request and operation IDs, same
revision) instead of stopping it part-way through its waves. The Argo client
repeats a read (GET) up to three times after a transport failure, its own
30-second timeout or a 500/502/503/504 answer; it never repeats a write. After
the owned sync succeeds, verification uses a bounded series of
status readbacks without repeating native effects. Every read retains the deployment,
selection, Application UID and owned-operation fences; final acceptance still
requires genuine `Synced` and `Healthy` status. Acceptance also requires exact deployment
history, ready running image digests, and configured runtime checks. Release
mutations have one Activity attempt. An ambiguous failure retains the
environment lock until an operator inspects the recorded external operation and
explicitly releases it with evidence through Delivery.

The ordinary Delivery role also receives its existing scoped registry reader.
An alternate CRI index is accepted only after immutable registry bytes prove the
complete qualified runnable descriptor set and the running config; differences
must be positively identified attestation descriptors. Artifact records stay immutable.

The production image bundles the guarded Argo command. A missing bundle fails
instead of selecting another implementation. Development runs the source
command. PostgreSQL, Temporal and ArgoCD recovery remain available through their
existing operator tools without requiring a healthy Delivery executor.

The bounded worker proof Job runner targets `delivery-worker-jobs`
and Delivery's reserved Kueue slot on liskov, which platform Jobs share. A
source-owned recipe controls the command,
credential keys, resources, and checkout. The executor records the exact Job
UID and canonical request fingerprint before waiting, and inspects an existing
Job before creating one. Ordinary stage Pods have no Kubernetes or vault token.
Worker proof Jobs project only registry-read credentials and fixed
Temporal/metrics access. The separate `delivery-platform` Activity role uses
`delivery-platform-jobs`. Its Job-create authority intentionally includes every
managed provider credential projected in that namespace: fixed child recipes
limit normal execution, but do not isolate those credentials from a compromised
platform worker. The ordinary Delivery worker cannot create Jobs there.
Platform capability registration remains inactive until reviewed provisioning.
Only fixed platform recovery recipes mount `delivery-recovery-inspector`:
that account can read Jobs and list/read Pods in `delivery-platform-jobs` only.
It cannot create resources, execute commands in Pods, read Secrets or use cluster
permissions. Its projected token lets the independent native verifier repeat
terminal-executor observations immediately before a recovery mutation. Once a
stage Job is terminal and Delivery confirms its owning deployment is settled
(`succeeded`, `failed`, or `canceled` with `recoveryRequired: false` and no
pending recovery intent or unrestored barrier), `deliveryDispatchWorkflow`
reaps the Job with background propagation through the owning worker's
namespace-scoped controller Role; lookup errors fail closed.

Every stage Job runs in a persistent workspace claim on liskov's ZFS pool,
one per install profile and Job namespace (`delivery-stage-workspace-full` and,
for image provenance, `delivery-stage-workspace-production`;
`DELIVERY_STAGE_WORKSPACE_CLAIMS`), never in an emptyDir on the OS disk. A Job
locks the claim and discards the previous Job's scratch. The claim keeps a
bare Git object store (`/workspace/git`) whose `delivery-checkout` branch
names the previous revision, so a depth-1 fetch negotiates against it and
downloads only what changed; without that ref the fetch is the whole ~670 MB
tree. Everything in the store except its objects, shallow boundary and that
ref is rebuilt for every Job, and `git fsck --full` must pass, or the Job
writes a `git-store-reset` JSON event to stderr and fetches into an empty
store. Git reads no configuration from the kept `/workspace/home`
(`GIT_CONFIG_GLOBAL=/dev/null`, `GIT_CONFIG_NOSYSTEM=1`, and
`core.attributesFile=/dev/null` in each repository), so nothing a Job or
candidate test leaves there can run hooks or hide a changed file. The
checkout's own repository is new for every Job and borrows the store's
objects through alternates. Its index starts without stat data, so every
tracked file's exact bytes are hashed against the revision (with attributes
that disable end-of-line and filter conversion for that step only); everything
untracked except `node_modules`, nested repositories and stray
`.gitattributes` included, is removed, as is any `.git` below the root outside
`node_modules` (which `git clean` never lists under a tracked directory), and
`reset --hard` rewrites only the files whose bytes differ, with the revision's
own attributes. The tracked tree must then report no change. The tree
therefore equals the revision whatever an earlier Job left, and
`bun install --frozen-lockfile` writes only what the lockfile changed.
`node_modules` is kept only when the previous install wrote its completion
marker, `.git/delivery-install-complete`. Every bootstrap, earlier ones
included, deletes `.git`, so an install cut short or any run of an earlier
bootstrap leaves no marker, and the next Job removes every `node_modules`,
installs from scratch and writes an `install-reset` event. The store is repacked to one revision once it holds
more than eight packs.
Generated code, the `llm-models` runtime build and the toolkit binary are kept
as hard links in `/workspace/prepared` with a sha256 manifest, keyed by the
revision, runner image and bootstrap; a Job with the same key restores them
only if every file still matches and no kept path is or lies under a tracked
path, `.git` or `node_modules`, and the tracked tree must still be clean
afterwards (otherwise the Job fails and discards them). Test recipes always
regenerate. Mise reads baked tools directly from the current runner image and
keeps tools it downloads on the workspace claim. A change to the runner image
therefore cannot leave links into the previous image in the downloaded tool
store. Image provenance installs only the Temporal workspace's production
dependencies, on its own claim so the two profiles never rewrite each other.
A Job installs only the tools its recipe runs, under `MISE_LOCKED=1`: it runs
the executor's revision, which can predate the image's pins, and locked mode
installs a version the image lacks only from a checksum that revision's
`mise.lock` records. Image provenance installs `bun node jq helm`; `awscli`
(no checksum before 2.41) is installed only for OpenTofu recipes and stack
archive downloads, the only places `aws` runs.
A worker
candidate at the executor's own revision reuses the prepared checkout. Any other
candidate is prepared the same way in `/workspace/candidate`, a real
directory the claim keeps beside the executor's (a symlink there is replaced,
and a path that resolves to, inside or above the executor's checkout is
refused): a fresh repository borrows the executor's objects, a blobless fetch
adds the candidate's commit and trees, and the byte-verified clean, reset and
`bun install --frozen-lockfile` write only its difference from the previous
candidate, with the same completion marker guarding its `node_modules`. Candidate `mise exec` never
auto-installs tools that the unprivileged Job cannot read from the image, such
as Rust. Adoption and recovery accept only the current bootstrap and the exact
earlier ones listed in `PREVIOUS_DELIVERY_JOB_BOOTSTRAPS`, and the retired
emptyDir workspace layout exactly as those Jobs carried it. Every other pod
field is still compared.

Platform releases freeze qualified source builds and the complete original
chart inventory. Root mutations reuse `release-root`; central must first be
delegated so root cannot change its protected control-plane templates.
Delivery invokes that same canonical root library directly and repeats its
existing PostgreSQL/native admission before staging, child reconciliation and
finalization. The admission binds the frozen request, exact chart inventory,
generation and recorded native Job identity; a newer chart publication cannot
replace a still-owned selection or recovery. Standalone CLI releases retain
their published-latest check. Both paths retain the same lifecycle, immutable
field, request ownership, pruning and verified release receipt checks.
OpenTofu planning and applying are separate Deployments. Plans capture state
lineage and serial, action counts, native Job UID, and the exact source build.
The bounded saved plan is encrypted with the dedicated
`DELIVERY_PLAN_ENCRYPTION_PASSPHRASE` credential and stored behind execute-only
API endpoints. Apply checks the frozen metadata, authentication tag, expiry and
current state, then applies that saved file without replanning. Existing
sensitive stack policies require approval of the exact plan; routine stacks
retain automatic execution after their prerequisites. Provider subprocesses
receive their declared stack credentials, excluding the Delivery API token.

Worker releases freeze an environment-owned PostgreSQL pool into each
Deployment. Only the reviewed central and Scout host profiles are allowed;
pool entries select immutable original image artifacts and zero or one replica.
Central hosts serve both `prod` and `beta`. Their rollout plan records both
namespaces, and each explicit routing step checks both. Replay, exact image
identity, pinned canaries, healthy pollers and beta prerequisites precede direct
promotion. A normally routed canary then verifies each namespace. There are no
fixed traffic bake periods; original hosts remain until independent drainage
proof permits retirement. A partial routing response is inspected before
repeating the same step.

A retired host stays in the frozen PostgreSQL pool at zero replicas, so that
pool grows with every rollout, but nothing rendered from it does. Worker stage
Jobs read only live hosts, so their request (the `DELIVERY_JOB_REQUEST`
environment string) freezes only those, and its size does not grow with
retirements. A request over the kernel's 128 KiB exec limit for one environment
string is refused before the stage records an operation or a Job exists, rather
than failing in the container with `argument list too long`.

The chart's `delivery.workerPool` parameter carries the live hosts, plus the
hosts a `retire-host` deployment is retiring, at zero replicas. A host an
earlier retirement scaled to zero is left out: that retirement's accepted
proof showed its build neither current nor ramping and no open execution
pinned to it, and its Pods are gone, so its objects serve nothing. ArgoCD
stores the Application whole in etcd, with that parameter copied into its
spec, sync comparison, operation, result and every history entry, so
rendering every retired host had pushed the object toward etcd's 1.5 MiB
request limit. The image-provenance proof renders the chart with the same
live pool; retained hosts are never control-plane workloads, so its result is
unchanged. A rollback or redeploy that raises a retired build renders its host
again, from the frozen pool's retained row.

The sync step prunes the left-out hosts' objects (`provenRetiredHostPrunes`).
Its full sync still prunes all or nothing under the generic guard
(`statelessObjectSyncPrunes`), which refuses any ServiceAccount or custom
resource. When that leaves objects prune-pending, the step proves each
retired host on its own: the frozen pool holds its build at zero, every one of
its obsolete objects has its exact UID, namespace and Argo tracking, and its
Deployment is at zero replicas for that build. A second operation, under the
same request ID and revision, then prunes only those objects through ArgoCD's
`operation.sync.resources` (`argocd.ts sync-managed --prune-selected`). It
follows the full sync and never replaces it, because a selective operation
skips hooks and writes no history entry. One operation carries at most 200
objects, in whole hosts; later syncs take the rest.

Every other obsolete object stays prune-pending. The step logs each reason and
sets `delivery_worker_prune_pending_objects`, labelled by Application and by
owner (`retained-host` or `other`). A proof that fails, or a prune refused
before ArgoCD accepts it, keeps the accepted sync; a prune that fails after
ArgoCD accepted it fails the step. The `temporal` Application's own retired
hosts predate `temporal-workers`: its deployments freeze no worker pool, so
nothing proves those hosts and they stay pending.

A worker pod's termination grace is a maximum for in-flight Activities, never a
wait. On SIGTERM the entrypoint stops polling and gives running Activities
`activityDrainMs` to finish: 15 seconds, or 17 minutes on the promotion worker
(`packages/ops-model/src/temporal/worker-drain.ts`). The SDK then cancels what
is left, which costs those Activities an attempt. The homelab fleet policy test
fails when a worker pod's grace is shorter than its drain plus 15 seconds of
cleanup. Once every Worker's `run()` has settled, the entrypoint closes its
servers, its Temporal connections and telemetry. An open `NativeConnection`
keeps the SDK runtime referenced, so the process must close it to exit.
`POST_DRAIN_EXIT_MS` (10 s) bounds that cleanup: a process still alive that
long after its drain completed logs a warning and exits 1. The bound starts
only when the drain has completed, so it never shortens one. This matters to a
rollout because most workers use `Recreate`. The replacement waits for the old
pod to exit. The sync readback (10 minutes) and the
Deployment progress deadline (600 s) are both shorter than the promotion
worker's 18-minute grace. An idle worker that idled out its grace would fail
its own rollout; a worker that is still running a promotion legitimately may,
and that sync is retried by recovery rather than by shortening the grace.

The stateless gateway uses a rolling update with one extra pod during replacement
and zero unavailable replicas. GitHub webhooks reach the old pod while its
replacement reconciles schedules and opens its listeners. The new pod must pass
the health probe on port 9465 before Kubernetes retires the old one. Keep this
overlap in mind before adding a shared volume or a singleton subscription to the
gateway.

A model recipe's `worker-rollout` step runs the same Jobs. Its apply-safety
step first proves every retained image's Build ID and the served routes, and
refuses a pool that still has legacy pollers. Only then does it write the
Application, whose sync renders the retained-host pool. The step itself records
its intent, proves every host, then records the preflight's routing plan as
evidence before promoting and verifying. A resumed step routes by that recorded
plan and reattaches to any Job whose stage is already recorded.

A `retire-host` deployment of a model recipe runs only the worker
Application's apply-safety, sync, `worker-rollout` and oracle suite steps; it
re-selects the accepted set revision, so it activates no site or plugin
archive. Apply-safety and sync each submit fresh drainage and routing proofs
(one per retiring host) to the deployment's claim immediately before writing
the body and before syncing it, as the v1 executor does before its sync. The
sync renders the retiring hosts at zero replicas. The `worker-rollout` step
then promotes nothing: it reads the hosts back until the retired hosts have
no Pod and every retained host is ready with healthy pollers, and proves
every served route still reaches a retained host. Automatic retirement
proves every drained host in an idle environment and requests one batch
retirement for up to 16 of them, so a backlog of drained hosts clears in a
few deployments rather than one deployment per host; hosts past the limit
are proposed again on the next housekeeping tick. An operator retirement
still names a single host, which is a batch of one. Snapshots frozen before
batching carry only the singular retiring identity; the plural set is
derived from it, so those deployments still claim and settle.

A compound recipe, such as TSMC's companion and server, runs its sub-recipes'
steps in recipe order under one deployment and one lease. Each step key is
prefixed with its sub-recipe's position (`sub2-step-sync`). A model
`minecraft-upgrade` step restarts the retained world volume after the sync and
reads back that the server runs exactly `repository:version@digest`. Historical
`verified-restore` rows take the same path; scheduled Velero backups are the
only backup.

Before that sync, the server sub-recipe's `players-offline` step runs
`rcon-cli minecraft:list` in `minecraft-tsmc-0`. The Delivery worker holds a
Role limited to that pod for this. The gate reads vanilla's list, which counts
every connection the server holds, vanished staff included. The public Query
feed and The Storm's own `/list` both hide vanished staff. The Storm's `/list`
also shows the waking-hours virtual host, who has no connection to wait for. An
absent Pod or a container known to be stopped counts as empty. Readiness alone
does not prove that connected players have left: while the server is running, or
its state is unknown, the gate checks the console even if the Pod is unready.
While anyone is connected, or the console does not answer or answers with
nothing, the step waits and asks again each tick. An unknown reply fails it, and
the failure quotes the reply.

`streambot/prod`'s `stream-idle` step reads
`http://streambot-metrics.media.svc.cluster.local:9466/busy`, which a
NetworkPolicy admits from the Delivery worker alone. Streambot answers
`{ active }`, its voice rooms with playback under way. A name that does not
resolve or a refused connection means no Pod can be streaming, so the gate
passes. While rooms play, or `/busy` times out or answers a non-200 status, the
step waits and asks again each tick. A 200 with any other body fails it. The
hold is bounded by the recipe step's `holdLimitMinutes`: the Delivery API
records the gate stage's `startedAt` once, so the elapsed hold survives worker
restarts and replays, and once it reaches the limit the step succeeds and the
sync restarts Streambot, which resumes its sessions.

Rollbacks of TSMC stay refused.

A `channel` recipe freezes two steps, and only the npm store has an adapter
so far; any other store stops as a missing adapter. Both steps authenticate
with `NPM_TOKEN` from the Delivery worker's npm channel item.

- `step-publish` publishes the selected tarball under the `delivery-staged`
  dist-tag, but only if the registry lacks that version. It reads the
  tarball from the Delivery artifact store and verifies its digest first. It
  then reads back until the registry serves bytes whose sha256 matches the
  artifact.
- `step-pointer` moves the channel's dist-tag, such as `latest`, reads back
  that the tag resolves to the version, and drops the staging tag.

The registry's integrity and shasum are recorded as evidence. A published
version is never replaced: different bytes under the same version stop the
deployment. A rollback finds its version present and only moves the pointer.

Poller proofs make bounded exact-build instant readbacks when active polling
briefly reaches zero; success requires a fresh positive result, and query or
schema errors fail immediately.

Worker Jobs invoke the native Temporal CLI only for the fixed in-cluster
plaintext endpoint, with environment and file configuration disabled. This
prevents ambient API-key or TLS settings from changing that connection and
requires no vault access. External operator endpoints retain toolkit's
credential broker and explicit namespace/transport selection.

First ownership transfer uses a separate owned Argo bootstrap operation. It
keeps every legacy replica while creating retained hosts, and refuses any
legacy digest without qualified original-artifact coverage. Exact replacement
Pod images and healthy pollers on every served route must pass before the
final owned operation can scale legacy hosts to zero. Shared application roles
use the selected candidate image. The Delivery executor, Minecraft controller
and isolated platform worker belong to the separate `delivery-control-plane`
chart and Application. Application rollbacks never render those resources.
Their original Temporal image artifact remains an explicit cross-service
reference selected in PostgreSQL. Ordinary central releases render the exact
chart and reject historical archives that contain protected control-plane
workloads. Image equality alone could not protect commands, probes, credentials
or other template fields across application rollback.

Both Flags-consuming control-plane Activity roles export telemetry through the
internal OTLP collector. Their exporter bootstrap and collector egress belong
to the control-plane chart, so changing them uses the same independent upgrade
path, including chart-only upgrades that retain the original Temporal image.

The current catalog's `delivery-control-plane/2` recipe uses an ordinary owned
Application release. Its image tracks the original artifact accepted by
`temporal/prod`, so a chart-only release can retain the previous worker image
until that parent accepts its replacement. Verify the controller's actual image
before relying on new executor behavior or provider grants.

For a legacy `control-plane` recipe, an admin intent freezes the controller chart and original Temporal
image independently, including chart-only upgrades that retain older image
provenance. Its claim waits for every other Delivery execution and recovery to
settle, then blocks new claims while the independent platform Job runs. That
Job verifies the prior source, templates and ready Pods, applies the owned
selection with `sync-managed`, and independently observes the finished operation
and every new controller Pod. A different image must carry the immutable
`red.sjer.delivery.control-plane=delivery-control-plane/v2` OCI capability label
on every runnable platform, including the original baked image source SHA.
Pause the dispatch Schedule and drain other pending releases, baselines and
recoveries before requesting this upgrade. Inspect the returned deployment ID
and start its exact stable Workflow while dispatch remains paused:

```bash
toolkit temporal --namespace prod workflow start --workflow-id delivery/ACTUAL_DEPLOYMENT_ID --type deliveryDeploymentWorkflow --task-queue delivery-workflows --input '{"deploymentId":"ACTUAL_DEPLOYMENT_ID"}'
```

Read back that run before retrying; never substitute a new Workflow ID.
The independent Job journals the
ordinary Activity Deployment UID, template fingerprint and owned Pod UIDs,
stops that exact host with a resource-version/replica CAS, and waits for its
processes to disappear. Platform execution and the Workflow poller remain alive.
It verifies the dedicated queue has only its own exact open run, builds the
qualified candidate image's immutable original source with frozen dependencies,
and runs the real Node SDK replay against that run's complete history. Chart
source and retained image source may differ. A fresh history fingerprint,
paused Schedule, native templates, replica counts and stopped-process proof
must still match immediately before selection. A mismatch leaves source
unselected and restores only the same prior UID/template to one replica;
crash recovery uses the durable journal. No success can retain a stopped host.
The three steady roles request 300m CPU and 768 MiB total, with combined limits
of 3 CPU and 3 GiB; the optional Minecraft controller has its separate budget.
Activity replacement resumes only the same persisted native Job UID and frozen
fingerprint; a missing or replaced Job retains quarantine. Success advances
the control-plane acceptance pointer without accepting an application release.
The source bootstrap and platform ownership registries remain inactive pending
reviewed provisioning and live acceptance.

Platform recovery preserves the failed Deployment and its held quarantine. A
separate admin intent freezes that identity. Its independent native recipe
rechecks the closed original Workflow, every recorded Job UID/spec fingerprint,
and terminal owned executor Pods, including earlier recovery attempts. An absent
Job never proves absence of effects. Completion requires a fresh complete target
inspection and the original generation/snapshot/lock CAS. For a model OpenTofu
release canceled before saved-plan approval, the inspector also requires its
exact closed Workflow run and completed original plan Job. The frozen recovery
Job performs a fresh read-only plan. Settlement requires unchanged lineage and
serial and a completed Job that owns the observation. The proof plan cannot
authorize an apply. Root recovery verifies
the durable owned root termination and every frozen child source and health.
Only that receipt-bound root observation permits aggregated `Progressing` health;
each frozen child must still be `Synced` and `Healthy`. A legacy floating root
source never replaces the receipt's immutable selected revision. Root chart
templates pin their own Application to the selected chart's exact version, so
later artifact publication cannot retarget the active root Application.
Controller recovery verifies the exact prior or desired chart, full Pod templates
and original runtime image digests. Desired controller settlement also requires
the original owned finished Argo operation. No failed release becomes accepted.

The same verifier runs without a healthy Workflow or Activity worker, while
Delivery API, PostgreSQL, Kubernetes and the Temporal server remain reachable.
On a workstation or macOS host without an exported server API key, open a
loopback-only Temporal port-forward first:

```bash
kubectl --context admin@torvalds -n temporal port-forward service/temporal-temporal-server-service 7233:7233 --address 127.0.0.1
```

From the repository root in a second terminal, create and inspect the intent
using the brokered admin identity, then run the bounded operator command:

```bash
toolkit deploy platform recover DEPLOYMENT_ID --machine --expected-generation GENERATION --reason 'Independently settle this exact failed platform operation'
toolkit deploy platform recovery RECOVERY_INTENT_ID
env -u OP_SERVICE_ACCOUNT_TOKEN -u TEMPORAL_API_KEY TEMPORAL_ADDRESS=127.0.0.1:7233 TEMPORAL_TLS=false bun packages/temporal/scripts/rollout/platform-delivery-recovery.ts --intent RECOVERY_INTENT_ID --url DELIVERY_URL --context admin@torvalds --action inspect
```

If a root release is partial, `--action apply` reruns the existing guarded
`release-root` with its original request UUID and frozen inventory. For a
controller release it can synchronize only the already selected exact desired
source; it cannot select another chart or image. A pre-selection failure can be
settled by observing the unchanged healthy prior source instead.

Before manual settlement, pause the existing `delivery-dispatch` Schedule and
wait for its running dispatch Workflow to close. Create a fresh recovery intent
only after dispatch is quiet, so automatic read-only inspection cannot close it
while a human reviews the plan. An automated inspection that finds a partial
target fails its intent and preserves quarantine; it never applies changes.

```bash
toolkit temporal --namespace prod schedule toggle --pause --schedule-id delivery-dispatch --reason 'Manual platform recovery under held quarantine'
toolkit temporal --namespace prod schedule describe --schedule-id delivery-dispatch
toolkit temporal --namespace prod workflow list --query 'WorkflowType = "deliveryDispatchWorkflow" AND ExecutionStatus = "Running"'
```

A partial OpenTofu apply remains quarantined until a new recovery plan is saved
from the original source/stack and current native state. The plan has its own
honest recovery-intent identity and native Job receipt, encrypted bytes, expiry,
digest and state lineage/serial. For an existing reviewed-plan stack, a trusted
human must approve the displayed exact plan fingerprint; a machine admin cannot
approve it. Routine stacks retain their existing automatic policy.

```bash
bun packages/temporal/scripts/rollout/platform-delivery-recovery.ts --intent RECOVERY_INTENT_ID --url DELIVERY_URL --context admin@torvalds --action plan
toolkit deploy platform recovery RECOVERY_INTENT_ID
toolkit deploy platform recovery-approve RECOVERY_INTENT_ID --plan-fingerprint EXACT_PLAN_FINGERPRINT --decision approved --reason 'Reviewed exact recovery plan and native state'
bun packages/temporal/scripts/rollout/platform-delivery-recovery.ts --intent RECOVERY_INTENT_ID --url DELIVERY_URL --context admin@torvalds --action apply
bun packages/temporal/scripts/rollout/platform-delivery-recovery.ts --intent RECOVERY_INTENT_ID --url DELIVERY_URL --context admin@torvalds --action inspect
```

Apply authenticates the saved bytes and current state, checkpoints its own native
UID, renews admission, and excludes the API credential from the provider child.
The final inspection requires a no-change plan at the frozen source and stable
state. It alone releases quarantine. A missing/replaced apply Job is never
recreated; inspect its exact receipt and use a new admin intent if needed.

For a Discord plan quarantined when its unapproved approval-wait Workflow failed,
`--action inspect` uses the intent's qualified executor revision. Run it from a
clean checkout at that revision. The native Job still reads the original frozen
Discord archive and proves its saved-plan Job. Both the Job and the operator
driver verify the exact closed failed Workflow history. The Job runs a fresh
read-only plan, and settlement requires unchanged lineage and serial and no
apply authority. This evidence cannot approve or apply the original plan or
the recovery plan.

For an interrupted root attempt,
`--action inspect-stopped-root` runs the reviewed host source instead of the
failed Job's frozen source. It verifies terminal original native executors, a
closed Workflow, the owned frozen root operation and every rendered
Application's stable UID/source/lifecycle. Typed stopped settlement records
partial health and clears only stale ownership; it preserves the failed result
and accepts no root. An existing accepted root keeps its original pointer and
frozen snapshot; its historical receipt must still match that exact prior.
A corrected independently qualified API must support this
outcome before using the host command; the next corrected root still follows
normal exact-source `release-root`.

```bash
toolkit temporal --namespace prod schedule toggle --unpause --schedule-id delivery-dispatch --reason 'Independent platform recovery verified and quarantine settled'
```

Static archive activation is delegated by the reviewed bucket ownership map:
thirteen independent sites and both Scout frontend stages use their exact
registered environments. These buckets require immutable artifact publication
and cannot fall back to a legacy writer; unknown or mismatched owners refuse.

Static archives and Forum releases use a foreground maintenance command rather
than an automatic recovery worker. Pause both the `delivery-dispatch` and
`delivery-housekeeping` Schedules, wait for every
claimed Delivery Workflow and original native Job/Pod to finish (once a content
barrier is journaled, queued `deliveryDeploymentWorkflow` runs with no claim or
stages stay fenced by `requireNoContentBarrier` and must not be terminated), and
request a content recovery intent with `toolkit deploy sites recover` or
`toolkit deploy forum recover`. The command checkpoints and stops the exact
ordinary Activity host; do not scale it down before the first invocation.
API/PostgreSQL, ArgoCD, Kubernetes and the Temporal server must remain
reachable. A loopback-only Temporal port-forward supports a worker outage
without exporting a server key:

```bash
kubectl --context admin@torvalds -n temporal port-forward service/temporal-temporal-server-service 17233:7233 --address 127.0.0.1
```

In a second terminal (`--url` defaults to `https://delivery.tailnet-1a49.ts.net`):

```bash
env -u OP_SERVICE_ACCOUNT_TOKEN -u TEMPORAL_API_KEY TEMPORAL_ADDRESS=127.0.0.1:17233 TEMPORAL_TLS=false bun packages/temporal/scripts/rollout/content-delivery-recovery.ts --intent RECOVERY_INTENT_ID --url https://delivery.tailnet-1a49.ts.net --context admin@torvalds --action repair
```

The existing credential broker resolves the scoped executor, platform Argo
barrier identity (`DELIVERY_PLATFORM_ARGOCD_TOKEN`) and, only for static
targets, the registered static activator and cache-purge fields. It never
substitutes the broad Cloudflare operator token. Static repair reapplies the
frozen archive then independently checks bucket and public bytes; Scout also
requires its exact healthy backend and settled worker routes. Forum repair
copies the original Job under the operator's existing Kubernetes authority,
preserves its image/environment/volumes, and checkpoints the suspended child
before admission. No new service account or delegated cluster authority is
installed. Only journaled idempotent steps may repeat; uncertain installation,
add-on or content/account migration remains locked for native inspection with
the original backup. If the failed historical Job keeps the web wave pending,
the command prints the exact selective-sync instruction for the already selected
web Deployment and requires the same intent to be rerun. It never changes an
Argo source or restores a production database.

For an interrupted non-repeatable Forum step, `inspect` reports its step and
exact journal SHA256. Follow the Forum package's manual repair procedure while
the same maintenance owner and original backup remain held. After the native
operation is independently complete and its operator Pod has terminated, use:

```bash
env -u OP_SERVICE_ACCOUNT_TOKEN bun packages/temporal/scripts/rollout/content-delivery-recovery.ts --intent RECOVERY_INTENT_ID --url https://delivery.tailnet-1a49.ts.net --context admin@torvalds --action repair --acknowledge-step STEP --expected-journal-sha256 EXACT_JOURNAL_SHA256
```

The fixed read-only verifier must prove that exact step complete. The command
appends only that checkpoint, never replays it, and then continues the original
approved candidate. A changed journal, incomplete native migration or foreign
owner refuses without removing maintenance or replacing the original backup.

`--action inspect` verifies the frozen desired target without replaying its
repair. When the original Forum release container never reached migration and
the previously accepted deployment still serves, use `--action inspect-prior`
with the same intent. It requires exact terminal Job evidence, the original
accepted source in Argo CD history, and two matching read-only observations of
the prior runtime and its storage. The failed release may select another
licensed bundle. Once Kubernetes has reaped the failed release Job, the inspector
reads the live volume instead: the candidate must have written no release
journal, and the stored history must match what the serving release packages. If
the guarded sync was refused before Argo
CD received any request, no release Job exists. The inspector then requires the
last operation to be the prior release's own sync or automated self-heal,
finished before this deployment's `step-apply-safety` started. An archive connection refusal or DNS lookup
failure can prove the original init stopped before unpacking. If a subsequent
repair assembled the image before refusing a missing journal, the inspector
also checks the native image layers. A comparison of differing layers requires
`crane` and Python 3.11 or later on the operator host. It verifies the immutable
layers and the reviewed assembly implementation without extracting image files.
Ambiguous, partial, or changed mutations keep quarantine held.

Fresh native readback and the original PostgreSQL generation and lock
release quarantine while preserving the failed result and last acceptance.
Use `--action inspect` to resume a settled intent whose exact host restoration
acknowledgement was lost.
It restores only that host's UID/template and new Ready Pods. Stop the exact
port-forward and resume both Schedules after the restoration receipt is recorded.

If Delivery API or PostgreSQL is unavailable, restore availability before these
commands. Keep dispatch paused and stop new release authority. Inspect the
already selected sources and database without selecting another release:

```bash
kubectl --context admin@torvalds -n argocd get applications delivery delivery-control-plane -o custom-columns='NAME:.metadata.name,CHART:.spec.source.chart,REVISION:.spec.source.targetRevision'
kubectl --context admin@torvalds -n delivery get postgresql delivery-postgresql
kubectl --context admin@torvalds -n delivery get pods,persistentvolumeclaims
kubectl --context admin@torvalds -n velero get backups -o custom-columns='NAME:.metadata.name,PHASE:.status.phase,ERRORS:.status.errors,WARNINGS:.status.warnings'
```

For an intact catalog, the existing guarded infrastructure command can reconcile
only its already selected source. Use the recorded operation request UUID when
one exists. Broker the registered workload Argo credential through the existing
service-account wrapper, and strip vault access from the child:

```bash
ARGOCD_TOKEN=op://v64ocnykdqju4ui6j6pua56xw4/w7rrmm6v2agx7jk4qjsaybxaau/ARGOCD_TOKEN scripts/onepassword/with-service-account.sh op run -- env -u OP_SERVICE_ACCOUNT_TOKEN bun packages/homelab/scripts/argocd/argocd.ts sync-managed delivery --revision ALREADY_SELECTED_REVISION --request-id RECORDED_OR_NEW_REQUEST_UUID
```

For `delivery-control-plane`, use the platform credential
`op://v64ocnykdqju4ui6j6pua56xw4/orpriiyv36sxmybxe3fg4szdxq/ARGOCD_TOKEN`
with the same guarded command only after catalog integrity is established.
It restores the already selected native resources; it neither
changes PostgreSQL selection nor releases a lock. The root release and guarded
sync commands remain independent infrastructure recovery tools after CI stops
deploying workloads.

For damaged or missing data, stop every API writer and restore the Delivery
PostgreSQL volume from Velero's scheduled backups, which are the only backup,
with the
[PostgreSQL operator how-to](../docs/wiki/src/content/docs/how-to/upgrade-a-homelab-postgresql-major-version.md).
Then reconcile the API at its captured source and inspect actual Temporal,
native Job and Argo identities against restored records before resuming
submissions. A stale backup cannot justify accepting releases or clearing
quarantine.

Central's explicitly reviewed `caddy-s3proxy` sidecar stays an immutable chart
dependency; acceptance checks its ready Pods against the selected chart's
manifests. Unknown first-party dependencies fail source generation.

Retirement is another locked Deployment, with a frozen zero-replica snapshot.
Admission and source selection recheck PostgreSQL references and every served
namespace: the build must be neither current nor ramping, drainage must follow
its last deactivation, and exact visibility must report zero open executions.
Routing conflict tokens are read twice. Retirement keeps image provenance and
historical snapshots, and acceptance waits for retired Pods to disappear.
The next owned sync of the worker Application prunes the retired host's
objects under the guard described above. Prepared
definitions do not activate source delegation or live worker credentials.

Host-only `adopt-worker` requests independently observe original image build IDs,
ready Pods and every served route before materializing a baseline pool. They
never advance application acceptance pointers. Worker recovery uses a separate
immutable intent: the read-only verifier checks closed source execution, exact
terminal native Jobs, stable routing, captured source identity and live hosts,
then releases the held lock through a fresh generation CAS. The original failed
result and pool remain unchanged. The verifier reads the Application, Deployments
and Pods from the Delivery API's own readers, never the executor's ArgoCD token.
A model worker deployment is classified by its frozen recipe: its step keys,
`subN-` prefixed in a compound recipe, and the fixed sub-stages of the worker
Jobs. A requested sync is proved against the recipe's chart selection, an
unsynced apply-safety must leave the original hosts serving, and routing must
follow the plan the worker preflight recorded. A sync this deployment owns that
Argo ended `Failed` or `Error`, with no later step recorded, settles when the
Application still holds the rendered body, no route serves the candidate, no
execution references it, and every retained host runs its exact image. The
candidate host may exist; the next deployment replaces it. Any other stage, or
an unsettled step of another sub-recipe, fails closed.
A refusal the frozen record decides (identity, stages, owned request) is a
non-retryable `DeliveryWorkerRecoveryRefused`; any other failure, such as a
Kubernetes or Delivery API that does not answer during a control-plane
restart, is retried up to ten times within an hour before the intent fails.
`scripts/rollout/worker-delivery-recovery.ts` runs the same verifier through
brokered operator credentials when Activity workers are unavailable; it never
resumes effects or accepts the failed release.

TSMC releases restart the retained world PVC through owned Argo reconciliation
and exact Ready image checks. Scheduled Velero backups are the only backup.
Open Workflow histories that already scheduled preservation or recovery
dispatch keep those commands; the activities fail closed and do not take or
restore a volume.

The cutover uses one coordinated maintenance window: stop legacy CI release
authority, bootstrap the API and independent control-plane chart, register the
actual qualified current state, and transfer reviewed ownership before resuming
submissions. Empty source registries leave the existing live owners unchanged
until that window. Woodpecker's final role is verification, builds, immutable
artifact publication and provenance; release selection and execution belong to
Delivery. Remove pending deployment pin updates and legacy deployment flows as
part of that cutover, rather than leaving two permanent release owners.

Temporal workflow worker for the monorepo. It consolidates what used to be K8s
CronJobs, in-process cron, and custom job queues into one durable, observable
scheduler: declarative schedules (home automation, reports, maintenance),
generic report-only Codex SDK agent tasks through the LLM gateway, including the daily
homelab audit, deterministic PR-opening refresh jobs, and webhook ingress
(GitHub merge-conflict check and build cancel, Xcode Cloud, iOS sleep).
Closed PR cleanup matches Woodpecker pull-request refs or source-branch pushes
at the exact head commit before cancelling active jobs.

The existing five-minute CI cache maintenance schedule also collects the
separate main and PR source caches on Liskov. Its activity acquires the clone
helper's exclusive GC lock, retains seven days, and trims each data claim to
8 GiB. It preserves active readers and emits its own maintenance outcome.

### Merge queue and provider authority

The `prod` Schedule `merge-tick` starts `runMergeTick` on
`monorepo-workflows` once a minute. Overlapping starts are skipped. Each
tick consumes at most twelve ready operations in order, starting no more
after 45 seconds. Hub owns the queue, single-use leases and backoff. The
dedicated `merge` activity queue runs one operation at a time. A provider
call gets one attempt. Only acknowledgement of its durable result can be
retried. After an uncertain write, use read-only reconciliation before
taking any further action on that batch.

During failure isolation, `agent-delivery-sync` can ask the existing PR owner
to investigate a recent Hub repair hint on the owning machine. It checks the
queued batch, attempt, train and head against the current open PR and its
checks. Advice expires within ten minutes of the split and repeats across
child trains share one deduplication key. The owner can prepare a local fix
but must wait for CI confirmation and recheck the head and batch before
pushing, cancelling or retrying. A confirmed `needs-action` wakeup is separate.

GitHub requires Contents write permission to read an asynchronous merge
receipt. The worker requests that permission and Pull requests read only
when checking a known receipt UUID on this repository. The reconciliation
adapter issues only GET requests. Without a receipt it uses read permissions
to verify the landed commits. An expired receipt cannot establish rejection.
An explicit HTTP 400, 403, 404 or 422 from the initial PUT stops that attempt
for operator action.

GitHub readback of the ordered commits ends the merge wait and releases
the writer. A separate read-only observation looks up the last commit's
exact `push` to `refs/heads/main`. It links physical pipeline numbers,
counts duplicates and verifies successful `verify` and `delivery-publish`
workflows. A later green commit cannot qualify an interrupted run.
Competing publication attempts remain ambiguous. After four hours without
complete evidence, inspect Woodpecker and Delivery directly. A terminal
merge with missing, failed, superseded or ambiguous CI needs investigation.
Registration alone does not prove artifact qualification, deployment or
runtime acceptance.

#### Provisioning and exclusive cutover

Use `MERGE_RELEASE` in `packages/ops-model/src/merge/release.ts` as the
reviewed deployment configuration. The `prepared` setting creates no
database, worker, secrets or producer grants. The Schedule starts paused
and keeps its operator state across reconciliations.

1. Create a dedicated GitHub App installed only on
   `shepherdjerred/monorepo`. Grant contents and pull requests write,
   checks, statuses and administration read. Record its numeric **App**
   ID as `appId` separately from its installation ID, and its exact
   `slug[bot]` as `appLogin`. Verify each producer's GitHub login
   independently. The worker compares both App ID and slug before dispatch.
2. Use distinct vault items for the Hub/worker bearer
   (`MERGE_WORKER_TOKEN`), provider credentials
   (`MERGE_GITHUB_APP_ID`, `MERGE_GITHUB_APP_INSTALLATION_ID`,
   `MERGE_GITHUB_APP_PRIVATE_KEY`, read-only `MERGE_WOODPECKER_TOKEN`),
   and each submission producer in `MergeProducerSchema`. Use unique
   bearers of at least 32 characters. Each producer item has the single
   field named by `mergeProducerTokenName`. Hub receives the bearers.
   Only the worker receives the provider item. The repo worker gets link
   repair, Scout gets its five generators, and only image refresh and
   Cooklang publication steps receive their respective CI credentials.
3. Refresh the homelab vault snapshot and configure `provisioned` with
   the item IDs and verified logins. Check every field and run
   `bun run --cwd packages/homelab/src/cdk8s check:1password`. Deploy
   through Delivery. The dedicated PostgreSQL owner has no extra role
   flags. Hub's `merge-migrate` init container runs
   `bun run --cwd /app/packages/alert-dashboard migrate:merge` against
   `merge_db` before Hub starts. Confirm `/readyz/merge`, operator identity,
   the isolated `merge` poller and both Woodpecker sender allowlists.
   The provisioned worker still declines claims.
4. Prove the App ID and rule behavior in an isolated repository before
   activation. Confirm the Workflow candidate handles 100% of starts, the
   new CI extension and submitters are deployed, prior auto-merges are
   drained and `merge-tick` remains paused. Synthesize the GitHub OpenTofu
   stack with the reviewed `active` configuration, inspect its plan and
   deploy through Delivery. This switches producers and disables native
   auto-merge. The existing main ruleset requires squash PRs and all three
   checks. The separate `merge-writer` ruleset restricts updates. Only
   this second ruleset gives the App a PR-only exception. Both retain
   the existing PR-only administrator recovery path.
5. Check the deployed exception lists with administrator access. GitHub
   omits these lists for a read-only ruleset client. The worker checks
   effective rules and repository settings before dispatch. Verify blocked
   ordinary writers, blocked direct pushes, blocked red PRs and a green
   atomic stack via the App in isolation. Explicitly unpause `merge-tick`
   only after confirming the deployed configuration. Verify one physical main
   pipeline per landing, published artifacts, Delivery qualification,
   reconciliation and runtime behavior separately.

Pause the Schedule to stop new ticks. Let an in-flight operation finish
and reconcile ambiguous writes before changing authority. Preserve the
database, credentials and queue during recovery. Reverting to `prepared`
would remove provisioned resources.

### CI maintenance dispatch

The `ci-maintenance-dispatch` schedule runs every five minutes in `prod` with
SKIP overlap and a five-minute catchup window. Its bounded tick wakes the
durable `ci-maintenance-coordinator` on `monorepo-workflows`. All GitHub and
Woodpecker I/O runs on `repo-automation`. The production inventory enables
`ci-maintenance-dispatch-enabled`; its runtime fallback remains off.
Registration creates this schedule
paused because older stable workers do not register `runCiMaintenanceTick`.
After candidate promotion and both manual maintenance canaries pass, enable the
dispatch flag and unpause this exact schedule. Reconciliation preserves the
operator's subsequent pause state.

Describe the workflow and read its `ciMaintenance` memo for the pending request ID, pipeline receipt,
queue and start times, any age-out, completed fingerprints, pre-work retry,
RAM seed retry and age-out counts, the last successful inspection (`inspectedAt`), when
inspection tracking began (`inspectionTrackedSince`), and blocked streams. The coordinator allows one submission at a time, coalesces repeated ticks, and retains fingerprints
across worker replacement and continue-as-new. The memo is refreshed after
each tick; Workflow history records in-flight writes before that snapshot.
CI image fingerprints cover
the tool manifest, lockfile, and Dockerfiles. Ready generated PRs freeze their stream.

Active manual runs on the owner's `ci-canary/` branches defer automatic maintenance so their
measurements do not compete with its I/O. Admission queries active manual statuses
across branches within a shared ten-second deadline and checks again immediately
before submission. A full active-status page defers maintenance conservatively;
completed history cannot hide an active canary. Receipt reconciliation keeps its
separate bounded main history query. Terminal canaries
release this hold naturally; the schedule remains unpaused. Other CI can still
arrive after admission, so benchmark collectors must verify isolation throughout.

The optional `workspace-seeds` stream uses the verified main SHA as its
fingerprint and is gated separately by `ci-workspace-seed-refresh-enabled`
(production default off). It uses the existing coordinator and schedule,
publishing verify and browser profiles in ordered containers. Its final
`workspace-seeds-result` command emits the unique maintenance receipt only
after both profiles finish. Capacity deferral leaves the fingerprint pending
for a later tick. The extension's workspace-cache reference documents the
immutable generation and reader-lock contract.

The `workspace-golden` stream, gated by `ci-workspace-golden-refresh-enabled`,
refreshes the NVMe golden workspace when its dependency inputs change and at
least daily. After its pipeline succeeds, the infra worker snapshots the claim
and selects the snapshot in `ci-workspace-golden`; only then is the fingerprint
completed. The `workspace-golden-ram` stream rides on it: while
`ci-workspace-golden-ram-enabled` (Temporal's side of
`woodpecker-ram-workspace-enabled`) is on and the NVMe candidate exists, an
infra read proposes a RAM seed at the same source, with
the selected NVMe snapshot and the live RAM pool GUID as its fingerprint. It is
seeded again after each NVMe refresh and each reboot. Before submitting it, the
infra worker makes `woodpecker-workspace-golden-ram` belong to the live pool.
It withdraws the selected RAM snapshot, waits for a fresh published route and a
production-binding server dry run to send new claims to NVMe, then waits for
Pending and Bound claims using an old RAM snapshot to drain. It deletes old
snapshots before the in-place copy, because retained blocks count against the
RAM golden claim's 12Gi quota. It waits for a fresh pool reading with at least
14Gi free before submitting the copy; deletion alone does not prove ZFS has
released the blocks. A deferred seed leaves the NVMe fallback active
and does not spend a pipeline retry. After a successful copy, the infra worker
snapshots the claim and selects it in `ci-workspace-golden-ram` with the GUID.
A RAM claim, read or snapshot failure affects only the RAM stream. Patch
`ci-maintenance-golden-ram-v1` keeps earlier coordinator histories replaying
without the RAM activities; `ci-maintenance-golden-ram-renewal-v1` keeps their
earlier seed behavior on replay.

Every tick ends with a RAM pool trim check (patch `ci-maintenance-ram-trim-v1`,
extended by `ci-maintenance-ram-trim-on-full-v1`). An infra activity reads
`residentBytes`, `allocBytes` and `publishedAt` from the `ci-workspace-route`
ConfigMap and `zpool status -t zfspv-pool-ram` through liskov's
`zfs-zpool-collector` pod. When the route is ONLINE and at most five minutes
old, no trim is running or suspended, and drift (resident minus allocated) is
at least 2 GiB above the residual the last trim on that pool GUID left — or at
least 256 MiB above the residual while the route is `full` — a second activity
runs `zpool trim zfspv-pool-ram` without waiting. The memo's `ramTrim` holds
the request and its residual, `ramTrimObservation` the latest outcome. A failed
check or trim is recorded there and never fails the tick or another stream.

Qualify seeds through an owner-triggered manual `workspace-seeds` pipeline
before enabling automatic refresh. The dispatcher and its repo-automation
worker run in `prod`; the producer flag is an explicit production control.
Canary branches target beta consumer flags and do not require a beta dispatcher.

Writes have one activity attempt. After a lost response, subsequent ticks
search for the recorded request ID; they never repeat the POST blindly.
Read failures preserve state. A pipeline that fails after a command started
blocks that stream until an operator inspects it and sends `maintenanceRetry`
with its exact `kind` and `requestId`. The disposable `workspace-golden-ram`
stream is the exception: its expected failures pass (a reboot mid-seed, the
RAM pool filling beside verifies, an older snapshot held inside the claim's
quota), so it is resubmitted up to six consecutive times (`workRetries` in the
memo) before it blocks the same way. A pipeline that ends before any command
starts (a config-extension or forge error) is resubmitted automatically up to
six consecutive times per stream; the seventh such ending blocks the stream
with a reason that says so. The other streams may continue. An absent
submission requires an API/history audit first: send
`maintenanceConfirmAbsent` with its exact `requestId` and a non-secret
`evidence` explanation, then explicitly retry. That signal cannot clear a
request with a known pipeline receipt. Never confirm absence while the
original request or pipeline could still settle.

Only one request is pending at a time. Once a request has waited in
Woodpecker's queue for two hours without an agent taking it, each tick checks
Woodpecker's task queue (`/api/queue/info`) for evidence that it is stuck
rather than slow. Woodpecker hands each agent the oldest pending task it
matches, so a request behind a long backlog keeps its place and is never
canceled. It counts as stuck when newer tasks in its agent pool (`ci-pool`)
run ahead of it, when it heads an idle pool, or when the queue holds no task
for it. A busy concurrency group, a paused queue, or a pool that is taking no
work at all is not evidence against the request. A stuck request is re-read by
request ID and canceled only if no step has started, because Woodpecker's
cancel also kills running work. A cancel, once sent, is recorded and never
sent again, even when its result is unconfirmed; a check that fails before any
cancel is sent records nothing and runs again next tick. The canceled request
settles on a later read-back without counting a retry. Three consecutive stuck
age-outs block the stream; an agent taking one of its requests resets the
count. Streams are chosen round-robin after the last settled one, so an
aged-out stream waits for every other stream's turn.

Every tick also publishes health to Alertmanager from the infra worker's `ops`
queue, reading the coordinator memo and the cluster rather than the
coordinator itself. `CiMaintenanceStreamBlocked` (per `stream`) fires once a
stream has been blocked for 30 minutes. `CiMaintenanceRequestStalled` fires
once a pending request has had no receipt, or an unconfirmed age-out, for 30
minutes, or has waited without an agent for two and a half hours, or for
eight hours while its latest age-out check (`lastQueueCheck`) finds it
`waiting` behind older work in its pool. `CiMaintenanceCoordinatorStalled`
fires while dispatch is enabled and the coordinator has not completed an
inspection (`inspectedAt`) for 30 minutes on two reads a minute apart, so the
tick's own wake, for example after dispatch is turned back on, can refresh it
first. A coordinator that has never completed one is judged from
`inspectionTrackedSince`, which its first tick writes to the memo before
scheduling the inspection, so an inspection that fails or never finishes still
pages; continue-as-new keeps it. Only a memo with neither field, written before
tracking, is not judged. A `repo-automation` Activity holding that one-slot queue for over 30
minutes, such as a long git backup, also trips it. `CiWorkspaceGoldenStale` fires once the
selected golden snapshot is more than 36 hours old or its source commit trails
main by more than 36 hours, while `ci-workspace-golden-refresh-enabled` is on.
A source that cannot be read, or a flag whose Flags source failed, leaves out
only its own occurrences, which keep their state until their one-hour TTL; the
rest still publish, and a read that also fails the Activity's retry fails the
tick, which `temporal-failure-watch` reports. A healthy tick resolves every
occurrence it publishes.

Delivery's `temporal` recipe syncs the chart, waiting for every Deployment to
be Synced and Healthy, before its `worker-rollout` step routes Workflows to the
new build, so the `repo` and `infra` Activity workers register new Activities
first. A tick whose health Activity is not registered yet logs a warning
instead of failing.

`toolkit ci maintenance --json` lists recent maintenance receipts separately
from verification. A successful maintenance run must emit one structured
result, either completed or deferred for a ready PR. Deferred work does not
advance its completed fingerprint. Main verification requires the complete
release graph and cannot be cleared by a maintenance-only manual run.

### Nightly extended verify

The `ci-extended-verify-nightly` schedule runs `runCiExtendedVerifyWorkflow`
at 02:00 America/Los_Angeles in `prod` with SKIP overlap, the default
one-hour catchup window and a seven-hour execution timeout. The Workflow runs on
`monorepo-workflows`; its Woodpecker reads and the single write run on
`repo-automation`. It selects the newest complete main build (the same
`newestVerifiedMaintenanceSource` the coordinator uses), then POSTs one manual
`main` pipeline with message `ci-extended-verify/<request-uuid>` and variables
`CI_EXTENDED_REQUEST` and `CI_EXTENDED_SOURCE`. The config extension emits the
`verify-extended`, `paper-smoke-nightly` and `scout-design-audit-nightly`
workflows for that request, or an `extended-superseded` no-work step when
main's verified head moved first. The Workflow reads only the pipeline's
workflow states and requires all three to be present and green, so a red or
missing `paper-smoke-nightly` or `scout-design-audit-nightly` fails the night
like a red `verify-extended`. The request also emits the three browser
workflows; they must pass too, but their absence is not checked. The message is not a
`ci-maintenance/` message, so maintenance admission ignores the nightly run.

The write has one attempt. A lost response is read back by request ID after a
minute and never resubmitted; no receipt fails the Workflow for operator
review. While a `ci-canary/` run or maintenance pipeline is active the
submission is deferred in ten-minute steps, up to an hour, so canary
measurements are not skewed. The Workflow then polls the pipeline every two
minutes and refreshes its `ciExtendedVerify` memo (request ID, source,
pipeline number and URL, status, observation) on every tick. It stops waiting
five hours after submission: Woodpecker's 270-minute workflow timeout includes
the CI queue wait, so a pipeline still running then was starved of capacity.
Up to an hour of deferral, the five-hour deadline and the report fit inside the
seven-hour execution timeout, so a starved night ends as an explicit failure
instead of being cut off by Temporal.

A finished night is reported to Tracker. `collectExtendedVerifyEvidence`
(`repo-automation`) reads each unsuccessful required workflow's main-step log
for turbo's `Failed:` tasks (without any, it names the failing step and quotes
its last ten lines), finds the previous night and the last green night
among recent `ci-extended-verify/` pipelines, and lists the commits since each.
`reportExtendedVerifyNight` (`infra`, the only workers with Tracker egress)
keeps one open `AI` issue per red streak, keyed by the `nightly-extended-red`
label: the first red night creates it (project `ci-verification`, labels
`nightly-extended-red` and `Bug`, assigned to `NIGHTLY_RED_OWNER` in
`src/shared/ci-extended-verify.ts` when that is set), each further red night comments on it, and
the first green night comments and completes it. Every body and comment carries
`<!-- ci-extended-verify:pipeline:<N> verdict:<red|starved|green> -->`; the
activity reads the issue and its comments first and writes nothing when the
pipeline's marker is already there, so a retry never duplicates an issue or a
comment. A missing label fails the activity; paused Tracker writes are recorded
as `paused`. Reporting never changes the verdict: its outcome lands in the memo
(`outcome` and `report`).

A red pipeline still fails the Workflow with `ApplicationFailure.nonRetryable`
naming the pipeline number, URL and failed workflows (type
`CiExtendedVerifyRed`); `temporal-failure-watch` turns that into the usual
Alertmanager occurrence. A night with no test verdict at all, because the
deadline passed or every unfinished workflow was killed before turbo's summary,
is `starved` (type `CiExtendedVerifyStarved`, memo `outcome: "starved"`, and
counted separately in the streak issue). Runs recorded before the
`ci-extended-verify-owner-v1` patch marker replay the previous behavior.

To prove the report path, or re-post a night reported while Tracker writes were
paused, start the Workflow with `{"reportPipeline": <N>}`. It skips submission,
reports that nightly pipeline, and returns `{ outcome: "reported", verdict,
report }` instead of failing. Run it against the newest night; a second run for
the same pipeline reports `already-reported`.

```bash
toolkit temporal --namespace prod workflow start \
  --workflow-id "ci-extended-verify-report-26758-$(date -u +%Y%m%dT%H%M%SZ)" \
  --type runCiExtendedVerifyWorkflow --task-queue monorepo-workflows \
  --input '{"reportPipeline":26758}'
```

The dispatch flag `ci-extended-verify-dispatch-enabled` off, no
verified source, an hour of deferral or a superseded source end the run as
`skipped`, never failed. Registration creates the schedule paused because
older stable workers do not register `runCiExtendedVerifyWorkflow`; once the
candidate carrying it receives all Workflow traffic and the extension lane runs
the merged revision, enable the dispatch flag and unpause this exact schedule
(Tracker AI-485). Reconciliation preserves the operator's subsequent pause
state. `toolkit ci timings` reports these pipelines in the `extended` cohort,
and `toolkit ci main` ignores them because they lack the release graph.

Vacuum start verification reads Home Assistant recorder history after each start
request. Short cleaning transitions count as starts even when delayed state
polling sees the vacuum docked again. A witnessed start followed by logbook
`vacuum.return_to_base` context records `interrupted/commanded-return` in the
Workflow memo and outcome metric. The interruption alert is informational:
active, unsilenced and uninhibited alerts appear in the ops snapshot, while
Alertmanager routes them to the null receiver without paging or webhook-ledger
delivery. It never restarts the vacuum automatically or infers who sent the
command. Missing starts and unexplained stops remain failures.
Retained histories use the pre-history verification branch through a Temporal
patch marker.

Production uses one worker image across role-specific Kubernetes Deployments. The
`control` role owns schedule reconciliation and public HTTP/event surfaces
plus the `agent-chat-ingress` command queue and isolated
`agent-chat-delivery` queue. The credentialless
`workflows` role owns deterministic Workflow execution on
`monorepo-workflows`. The domain roles own only Activity
Workers, with separate registries, credentials, service accounts, and
concurrency budgets. The explicit `all` role composes every role in one process
for local development.

The repo worker reads first-party build provenance from private Docker Hub
images using its namespace's reader Secret. Its credential authenticates only
the Docker Hub token exchange for first-party repositories; upstream metadata
lookups remain anonymous.

The `etcd-backup` worker takes the six-hourly `etcd-snapshot`. It has its own
pod because its Talos credential can read all of etcd, and no other work should share
a pod with that. It can encrypt snapshots but not decrypt them. The Schedule starts paused; unpause it
once every Workflow worker runs `runEtcdSnapshotWorkflow`. The wiki covers
[restoring a snapshot](../docs/wiki/src/content/docs/how-to/restore-etcd-from-a-snapshot.md).

The infra worker's daily DNS audit reads the validated
`packages/homelab/src/domain-registry.json` inventory in its `getDomains`
Activity. Domains with `fastmailReady` are audited as mail domains; the others
are audited as parked. The inventory ships in the worker image, and Activity
results keep Workflow replay independent of later inventory changes.

The infra worker also collects Cloudflare R2 usage every six hours using its
Web Insights token. `cloudflare_r2_storage_bytes` reports storage from the latest
24-hour peak window, and `cloudflare_r2_operations_30d` reports trailing
requests by class. The account-level estimate uses R2 Standard pricing,
Class A and B requests, and the shared account allowances.

The same worker collects completed Backblaze B2 versions for the two large
backup buckets daily and the two smaller buckets every six hours. Each
activity processes at most 64 pages and yields after a 12-second scan
budget plus the in-flight request. The workflow carries the cursor and
totals between batches so other jobs can use the queue. Activities publish
bytes, version counts, and a success timestamp after the last page.
Prometheus combines the B2 storage run rate with the R2 estimate only while
both providers have complete, recent data. The B2 estimate excludes unfinished
uploads, overage on downloads, and other bill adjustments.

Temporal namespaces are environment-scoped: local servers use `dev`, Scout
beta uses `beta`, and production plus shared control-plane jobs use `prod`.
The shared cluster contains only the active `beta` and `prod` namespaces plus
Temporal's internal `temporal-system` namespace. Unexpected workflow starts in
any other namespace raise `TemporalUnexpectedNamespaceStartAttempted`.

The central Scout worker also polls the unchanged `scout` queue in `beta`
to drain retained executions. The central Workflow and reports workers also
poll `beta` for the explicit notification acceptance canary. Other central
Activity queues are `prod` only. Retired economy schedules are removed by
schedule reconciliation.

| Role              | Queue or surface                                                                       |                Activity concurrency |
| ----------------- | -------------------------------------------------------------------------------------- | ----------------------------------: |
| `control`         | schedules, HTTP APIs, `agent-chat-ingress`, `agent-chat-delivery`, `agent-chat-photon` |                         4 per queue |
| `home`            | `home`                                                                                 |                                   4 |
| `reports`         | `reports`                                                                              |                                   4 |
| `infra`           | `infra`, `mining-reset`; bounded Ops collection on `ops`                               | 1 on each legacy queue; 16 on `ops` |
| `repo`            | `repo-automation`, `pr-merge-conflicts`, `agent-chat-dispatch`, `agent-chat-receipts`  |                         1 per queue |
| `repo`            | `monorepo-code-review`                                                                 |                                   8 |
| `scout`           | `scout`                                                                                |                                   1 |
| `agent`           | `agent-task`                                                                           |                                   1 |
| `promotion`       | `storm-promotion`, `storm-promotion-control`                                           |                         1 per queue |
| `discord-archive` | `discord-archive`                                                                      |                                   1 |
| `glitter-context` | `glitter-context`                                                                      |                                   1 |
| `maintenance`     | `maintenance`                                                                          |                                   1 |
| `etcd-backup`     | `etcd-backup`                                                                          |                                   1 |
| `media-network`   | `media-network`                                                                        |                                   4 |
| `media-files`     | `media-files`                                                                          |                                   1 |
| `workflows`       | `monorepo-workflows`                                                                   |                                none |
| `streambot`       | `streambot`                                                                            |                                   1 |

The repo worker checks one PR or one main push at a time on
`pr-merge-conflicts`. Long dependency scans and backups can use the
`repo-automation` slot at the same time. Both queues still accept
`runCheckPrMergeConflicts` so checks scheduled on the original queue
can finish. When diagnosing a pending `ci/merge-conflict` status, inspect
the activity's recorded queue and its schedule-to-start time.

The `streambot-lol-playback` Schedule reconciles explicitly selected LoL series
through the isolated `streambot` Activity queue. The worker receives only its
internal Streambot endpoint and dedicated scheduler credential. Its tracing
bootstrap sends spans to the internal OTLP collector on port 4318; it has no
Flags management access or media user credentials. Streambot owns
the durable schedules, Discord authorization, media resolution, and playback
effects. The Schedule starts paused until both consumers are deployed and healthy;
its next execution reconciles uncertain prior effects from persisted playback
ownership rather than blindly repeating them. See the Streambot package README
for browsing and cancellation commands.

The `streambot-sports-refresh` Schedule uses the same queue, endpoint, and
credential to re-render Streambot's sports listings every two minutes from 06:00
to 00:59 Pacific. A refresh only replaces cached listings, so a skipped or failed
tick is covered by the next one.

The production manifests land in layers. The gateway, Workflow worker, and
domain Activity Workers deploy independently so each queue has its own
credentials, concurrency, health, and metrics boundary.

The [Media application](../media/README.md) defines two Activity roles in the
media Kubernetes namespace. Network Activities own authenticated provider,
qBittorrent, Plex, and notification calls. File Activities have read-only download
mounts and writable library mounts, without provider credentials. Deterministic
Media Workflows stay on `monorepo-workflows` in the `prod` Temporal namespace.
The application image publication gate controls whether the Media workloads are
synthesized. Media schedules are declared initially paused; their existence does
not establish that application workers or recovery procedures are ready.

All movie and TV lifecycle work shares the unified Media Temporal workflows
(`reconcileMediaIntentWorkflow`, `acquireMediaSubtitlesWorkflow`,
`installMediaSubtitleWorkflow`, `maintainMediaSubtitlesV1Workflow`,
`observePlexEventHintWorkflow`, `cleanupMediaUpgradeWorkflow`,
`restoreMediaWorkflow`, and the bounded sweep workflows). The former parallel
`movie-editions` v4 workflows, the four `SubtitleReplacement*` workflows
(`prepareSubtitleReplacementWorkflow`, `applySubtitleReplacementWorkflow`,
`reconcileSubtitleReplacementWorkflow`, `cleanupSubtitleReplacementWorkflow`),
and `reverifyPlexBindingWorkflow` were removed; subtitle replacement now reuses
atomic sidecar installation through `acquireMediaSubtitlesWorkflow` and
`installMediaSubtitleWorkflow`, and Plex bindings are upserted directly during
publication and inventory reconciliation.

`refreshMediaCatalogWorkflow` retries a checkpointed TMDB page up to five
attempts, with a five-minute attempt timeout and a forty-minute total. The
backoff starts at thirty seconds and respects provider retry instructions.
After an exhausted availability or rate-limit failure, Media records a failed
operation for the next periodic pass. Direct refreshes, authentication,
malformed data and internal failures also fail the Workflow. The `media-catalog-refresh-recovery-v1`
patch retains the original Activity options for existing histories.

Recent-provider feed matching uses the same management authority for monitored
adopted movies and individual TV episodes. Its Network adapter captures the SDK
deadline and one provenance allowance before loading the runtime, then retains
them through candidate selection and the acquisition command's transaction.

Media Activity declarations provide finite schedule-to-close deadlines as well
as start-to-close deadlines. Ordinary acquisition, notification, recovery and
cleanup Activities explicitly retain their historical 315,360,000,000 ms total
window, because servers normalize omitted totals differently. Per-attempt
timeouts and retry limits are unchanged. Execution adapters pass Temporal's
Activity `AbortSignal` and `heartbeat` checkpoint through configuration,
network, and filesystem work.

Ordinary acquisition histories with `ordinary-media-staging-batches-v1` use the
existing `inspectAndStageMedia` Activity with an explicit optional batching hint.
One inspection-only call retains the immutable whole plan, followed by at most
25 contiguous calls preparing and committing up to four files each. Progress and
later hints pin the same full-plan hash; a changed commitment cannot advance to
publication. Every call reacquires full current authority within its original
deadline; final publication still verifies the complete plan. Calls without the hint retain the original
whole-plan behavior, and new Workflows accept older Files workers' actual
`staged` or `blocked` replies. Histories without the patch marker replay their
original Activity inputs. Protected Files exceptions retain their existing
failure type and retry semantics while exposing only finite diagnostic codes,
allowlisted reasons or filesystem errno names, never private error text.

The `media-verify-upgrade-before-replace-v1` patch enables progressive
upgrade verification for a new immutable FilePlan. Files can expose up to four
temporary Plex aliases per Activity. Network verifies the replacement and its
current predecessor for every file before Files promotes the replacement. After
promotion and any pack outcome seal, Network verifies the permanent paths
before Files retires the aliases and the ordinary Plex binding completes.
Committed retries resume at permanent-path verification. Existing FilePlans
and histories without the patch retain their original publication commands.

Plex event hints use the existing durable outbox to start
`observePlexEventHintWorkflow` on `monorepo-workflows`; its only observation
Activity runs on `media-network`. History contains bounded media/mapping IDs,
never the webhook capability, raw payload, account or poster. The default-off
hint gate does not replace polling or final retention checks. A hint requests a
fresh scoped watch read; it grants no deletion authority.

Each watch observation obtains the current Activity cancellation signal and
heartbeat checkpoint before IO. Existing Workflow options remain unchanged. The
hint Activity declares both budgets, heartbeats and bounded retries, and
sanitizes failures before history encoding. Capability provisioning, proxy
URL-log privacy and actual PMS delivery remain separate prerequisites before
enabling hints.

The initially paused `media-capacity` schedule runs each minute with SKIP overlap.
Its new Workflow first observes canonical mounts on `media-network`, then samples
them on `media-files`; the API never mounts libraries. Each Activity checks the
typed `capacityObservationEnabled` flag once before allocating its durable
ordering token or performing IO. Collection creates
no ownership, writer, storage or deletion authority. Existing file operations
retain their independent capacity checks. Role-bound cycle and sample-attempt
counters reject late results, including retries of the same token. Missing,
expired or changed mount proof prevents sampling.

Capacity Activities use finite queue and execution budgets and propagate
Temporal's Activity cancellation signal and heartbeat checkpoint across
filesystem sampling and transactional writes. No existing Workflow history is
changed by this separate schedule and Workflow.

The infra process polls `ops` separately so every-five-minute snapshot fan-out
can overlap four bounded reads while heavyweight infra automation stays serial.
Ops queue routing is recorded with the `ops-isolated-activity-queue` Workflow
patch. Histories created before that patch retain their `infra` Activity queue;
the infra registry keeps the old Ops Activities available to drain them. The
same worker credentials, pod limits, and metrics endpoint serve both queues.

Hub CI uses two dedicated Ops workflows. `ops-ci-dashboard` samples the
Woodpecker queue, monorepo jobs, and Kueue admission every minute.
`ops-ci-dashboard-timings` refreshes the seven-day timing cohort every
15 minutes. Both skip overlaps and publish through Hub's Ops ingest boundary.
The Woodpecker queue API requires an administrator credential on the worker.

The weekly `ci-budget-audit-weekly` schedule (`runCiBudgetAuditWorkflow`,
Mondays at 08:00 Pacific, SKIP overlap, initially paused until 100% candidate
traffic) runs `runCiBudgetAudit` on `TASK_QUEUES.OPS` (`infra` worker). It
evaluates five trailing 7-day CI health budgets across SeaweedFS verify
diagnostics (`ci-handoff/*/diagnostics-verify.json`), Woodpecker workflow
timings and bounded step logs, and Merge Train throughput/waste, and
idempotently creates or upvotes+comments deduplicated `[ci-budget]` `AI`
Tracker improvement issues (`ci-verification` project) only when a budget is
breached.

The daily `llm-price-backfill` schedule (`runLlmPriceBackfill`, `infra` queue,
SKIP overlap) prices LLM turns that the gateway recorded without a price, in
pages of 1000 and at most 100 pages per run. It is initially paused. Review the
dry run from the gateway's `POST /admin/v1/finance/backfill` before unpausing it,
because the added cost counts against current budgets. Mark repeated turns first,
through the gateway's `POST /admin/v1/finance/duplicates`, or the backfill gives
them a price as well.

The daily `llm-budget-totals-check` schedule (`runLlmBudgetTotalsCheck`, `infra`
queue, SKIP overlap) asks the gateway whether the daily totals that its budgets
read equal the recorded turns. It corrects nothing. Differences increase
`llm_budget_totals_mismatches_total`, which raises `LlmGatewayBudgetTotalsWrong`;
the gateway's README says how to respond.

The work collector reads Tracker through the credentialless `TRACKER_URL`
bootstrap endpoint and builds issue links from `TRACKER_PUBLIC_URL`, which the
browser can reach. New Workflow histories use the `ops-tracker-source` patch
and `collectOpsTracker`; the registered `collectOpsLinear` alias also reads
Tracker while old histories drain. Publication normalizes recorded legacy
source values before building a snapshot. The collector emits
`tracker_issues_open`, with `SJ` triage retaining its needs-owner meaning.

The tracker attachment cleanup uses the serial infra queue hourly, deleting at
most 100 staged files older than 24 hours.
Its `tracker-staged-attachment-cleanup` schedule registers paused until tracker
is active and compatible Workflow workers receive all traffic. A tracker write
freeze returns a paused result; committed attachments are never candidates.
Unpause only after the service and worker acceptance checks.

Woodpecker log retention uses the serial infra queue on a daily 04:45 Pacific
Schedule with SKIP overlap, initially paused. The typed minimum retention is 30
days and destructive execution defaults off. Exact candidates, protections,
continuation cursors and deletion receipts remain in Workflow results; logs alone
are deleted. See the [operator procedure](../docs/wiki/src/content/docs/how-to/retain-woodpecker-logs.md)
for candidate rollout, dry-run review and activation.

SeaweedFS stores S3 lifecycle `Expiration` rules but never enforces them, so the
`seaweedfs-lifecycle-enforcer` schedule (daily 04:30 Pacific, SKIP overlap,
initially paused) applies them. It reads every bucket's live lifecycle
configuration and, for each Enabled rule with `Expiration.Days` over a key prefix
(an empty prefix is the whole bucket), lists the prefix in bounded eight-minute
Activity chunks on the serial infra queue. Tag, `Date`, version and transition
rules are reported as unsupported and skipped. The `seaweedfs-lifecycle-enforcer-mode`
flag defaults to `report`: nothing is deleted, and the Workflow result and
`seaweedfs_lifecycle_*` metrics carry per-rule candidate counts, bytes and sample
keys. `delete` mode deletes in batches of 1000 up to `…-max-deletes` per run, only
in buckets matching `…-buckets`. See the
[operator procedure](../docs/wiki/src/content/docs/how-to/enforce-seaweedfs-lifecycle-expiry.md).

The `delivery-artifact-retention` schedule (daily 05:15 Pacific, SKIP overlap,
initially paused) reclaims the `delivery-artifacts` bucket. The Workflow lists the
bucket and asks Delivery, which owns the decision, for the archives nothing can
still select or roll back to. `delivery-artifact-retention-mode` defaults to
`report`; `delete` mode works oldest first up to `…-max-deletes` and
`…-max-delete-bytes`. Before each batch of 25 it asks Delivery again and re-reads
every object; a new reference, a changed object or a read error deletes nothing in
that batch and ends the run. A delete Activity is never retried. See the
[operator procedure](../docs/wiki/src/content/docs/how-to/reclaim-delivery-artifacts.md).

The `pq-key-exchange-probe` schedule (every 15 minutes, SKIP overlap) keeps
post-quantum key exchange from regressing silently. One Activity on the infra
queue completes a TLS handshake with every endpoint in
`src/config/pq-probe-endpoints.ts` (the ten public zone apexes, `arcade.sjer.red`,
the kube-apiserver, both Talos APIs, the mail broker's STARTTLS listener, one
Spilo PostgreSQL cluster and Backblaze B2) and publishes the negotiated group as
`pq_probe_*` metrics. Each endpoint is typed `post-quantum` or `classical`: the
`PqKeyExchangeRegressed` and `PqKeyExchangeProbeFailed` alerts fire when a
`post-quantum` endpoint negotiates a classical group or cannot be probed, and
`PqKeyExchangeProbeStale` fires when the probe stops running. A `classical`
endpoint (Spilo until AI-1265, B2 as a vendor) is recorded without alerting; flip
its expectation in the same PR that fixes it. The Activity runs the pinned Node
binary in the worker image (`node-probe.ts`), because Bun's `tls` returns an
empty `getEphemeralKeyInfo()` and cannot report the group. The infra worker's
`temporal-infra-pq-probe-netpol` and the mail and artifacts ingress rules admit
only the handshake.

The `site-health-audit-daily` schedule (daily at `06:15 America/Los_Angeles`,
SKIP overlap) runs `runSiteHealthAudit` on `monorepo-workflows` and
`probeSiteHealth` on the `infra` queue. It probes every target in
`src/config/site-health-targets.ts` (all non-retired static sites and aliases
from `platform-model.json`, dynamic public sites, hidden companion apps, and
active apex `www.` redirects) for HSTS, CSP, crawl controls, `robots.txt`,
sitemaps, `llms.txt`, `favicon.ico`, real HTTP 404 responses, and `www.` 301
redirects, publishing `site_health_check_ok` and
`site_health_last_run_timestamp_seconds` gauges for the `SiteHealthRegression`
and `SiteHealthProbeStale` Prometheus alerts.

The `web-insights-monitor-daily` schedule (daily at `06:45 America/Los_Angeles`,
SKIP overlap) runs `runWebInsightsMonitor` on `monorepo-workflows` and
`collectWebInsights` on the `infra` queue. It collects 7-day GSC clicks,
impressions, and registered sitemap counts across all 9 verified domains, Bing
Webmaster indexed URL and crawl-error counts, Cloudflare 24-hour AI/search bot
traffic and 5xx error rates across all public hosts, and mobile PageSpeed
Insights scores for the 6 flagship URLs (`src/config/web-insights-targets.ts`),
publishing `web_insights_*` gauges for the `WebInsightsAiBot5xxRateHigh`,
`WebInsightsPsiScoreLow`, and `WebInsightsMonitorStale` Prometheus alerts, the
Grafana Web Insights dashboard, and Hub series presets.

The agent worker keeps the Temporal poller at UID 0 and launches provider
subprocesses at UID 1001. The owner firewall blocks provider access to Temporal.
The worker retains only `SETUID`, `SETGID`, `CHOWN`, `DAC_OVERRIDE`, and
`KILL`: it must set the provider identity, transfer fresh checkouts, read and
clean up private provider-owned session files, and terminate detached
provider-UID processes before that shared identity is reused.
Provider subprocesses lose these capabilities when their UID changes, and
`allowPrivilegeEscalation: false` prevents regaining them.

The Codex SDK writes structured-output schemas before the provider process
starts. Its launcher transfers only the SDK's privately owned temporary schema
file and directory to the provider UID before dropping privileges. It rejects
symlinks, hardlinks, extra files and paths outside the SDK temporary directory;
other parent-owned files remain private. The privileged schema helper starts
from its trusted source directory with an empty environment, private HOME
and XDG configuration paths, an explicit empty Bun configuration and automatic
environment-file loading disabled. The provider retains its assigned working
directory and environment after the helper completes.

Isolated Linux promotion runs explicitly select `linuxSandboxHelper: "bundled-codex"`
in the in-process runner contract. The existing root-owned provider wrapper adds
one protected `bwrap` alias before the complete original `PATH`. It selects the
official helper shipped with the pinned Codex CLI without removing system tools
or changing other workers. The launcher verifies the active CLI and platform
package versions, architecture-specific helper digest, and protected installation
and alias paths before dropping to the provider UID. A requested selection fails
closed on a custom CLI override, missing isolation, unsupported runtime, or missing
original `PATH`. The alias is removed with the existing per-run wrapper cleanup.
The production dependency stage normalizes only the resolved Codex JavaScript
entrypoint to root-owned `0755`; runtime verification rejects mutable files.
The [helper pins](src/lib/agent-runner/codex-bubblewrap-pins.json) must be reviewed
with Codex upgrades and the node seccomp profile. After the lockfile moves Codex,
`bun run codex:bubblewrap-pins` regenerates them from each Linux platform
tarball, which must match its `bun.lock` integrity; `--check` verifies them. Node installation and hash
readback precede the separate promotion chart opt-in; source and image checks do
not replace an offline boundary probe in the deployed amd64 container.

The image starts the worker under Tini to reap orphaned provider and tool
processes. The UID cleanup checks require those processes to disappear before
another turn starts; unreaped zombies otherwise block the queue. Claude's
required Linux sandbox dependencies, Bubblewrap and socat, ship in the image
and are checked by the image smoke gate.
Claude also requires a node and container policy that permit its sandbox's
user namespaces. Installed binaries alone do not prove that the sandbox can
start; verify a provider turn under the production subprocess identity.

The worker keeps its environment private to its own process. At startup it
checks this from a child process, and in `beta` and `prod` it exits with an
error if the check fails. A few roles log the error and continue; see
[`guard.ts`](src/lib/worker-environment/guard.ts). A crashed worker leaves no
core dump, and a debugger or `kubectl exec` as the worker's user cannot attach
to it or read its environment. Use `kubectl describe` for the configured
variables.

The shared agent runner keeps authentication separate from tool environments.
API-key automation uses the Codex SDK. Subscription chats use Claude Agent
SDK or Codex App Server with in-memory `chatgptAuthTokens` authentication and
ephemeral credential storage. Subscription Codex requires an isolated
`CODEX_HOME` without `auth.json`; dropped-UID Claude requires an explicit isolated
`HOME`. Both providers receive writable session directories, restored to the
worker after execution. Codex credential renewal is a terminal authentication
failure requiring an updated credential source, not a session-file write.

## Unit tests in CI

The `unit-core` group runs the activity tests in `src/activities/ops/` to
balance the two unit groups. Other activity unit tests run in
`unit-activities`. Both groups track the activity implementation files.

Each Bun unit file runs in an isolated fork. Setup defers loading
`@temporalio/testing` until a file imports it, then installs the server
lease hooks on the real SDK before returning it. Node workflow tests
install the same hooks during setup. Both runtimes tear down active
environments after the suite and check for leftover servers at exit.

## Workflow tests in CI

The `workflows-media` CI group runs the `media/`, `ha/`, `maintenance/` and
`photon/` directories under `src/workflows/` to balance the three workflow
groups. The top-level `media.test.ts` and `maintenance.test.ts` stay in
`workflows-core`. Only the extended tier runs `media/retention.test.ts`.
When moving a suite, keep its `ci-tests.json` selection and the matching
`turbo.json` task inputs together.

## Quick start

Run from `packages/temporal`:

```bash
TEMPORAL_NAMESPACE=dev TEMPORAL_WORKER_ROLE=all bun run start # start the local worker
bun run typecheck    # tsc --noEmit (stubs the HA schema first)
bun run test         # unit tests, including the workflow-bundle smoke test
bun run lint         # oxlint
toolkit deploy workers list temporal/prod --json
toolkit deploy status DEPLOYMENT_ID --json
```

Delivery owns worker release selection, replay, exact-version canaries,
progressive routing and retained-host retirement under a PostgreSQL environment
lock. Use `temporal/prod`, `scout-for-lol/beta`, or `scout-for-lol/prod` explicitly.
A rollback selects a previously accepted version set and preserves hosts still
serving current, ramping, canary or pinned executions. Git holds no promoted
worker pin, rejected-candidate queue or routing lease. Independent worker
recovery proves exact source, host, routing and execution state before releasing
ownership; it never rewrites a failed release as accepted. The control-plane
worker has its own frozen upgrade intent and original image provenance.
If an earlier attempt already made the exact candidate current, a normal retry
repeats the full preflight and final normally routed canary. Promotion reads back
that unchanged current route without repeating the routing write; active ramps
and missing or changed current routes still block continuation.

Retirement excludes known `AutoUpgrade` executions from historical host
references; their next Workflow Task follows normal deployment routing. Pinned
and one-time overrides remain pinned references, and missing or unknown
versioning behavior remains blocking. Retirement still requires the accepted
pool, routing exclusion and fresh native drainage or inactive-incarnation proof
in every served namespace; historical usage alone never supplies drainage.

Worker Jobs execute controller logic from the qualified executor's source.
Replay and canaries run in a separate clean checkout at the candidate image's
original source revision, with its frozen dependencies and build prerequisites.
Upgrading the controller does not reinterpret a reused candidate image as a new
build or replay the controller's Workflow code as the candidate.
For a rollback, the executor reads the exact restored deployment from Delivery
and freezes its successful acceptance, selection and retained worker artifact
into each routing Job. That proof must match the request's environment, service,
version set, recipe, configuration, image and build. It supplies the prior
production acceptance even after beta advances. New promotions still require
the candidate to be current in beta. Both paths retain image provenance, live
pollers, candidate replay, pinned canaries, stable-route checks and final
normally routed verification.
The candidate's locked Node toolchain also runs its Workflow unit tests. Replay
selects one exact retained execution per exported Workflow type in the target
namespace and worker queues, preferring the latest open run and otherwise the
latest closed run, with a bounded number of visibility reads in flight. Types
without retained history are reported; an entirely empty selection fails. Each
selected Workflow and run ID is passed explicitly to the candidate, without
provider credentials or history payload logging. The candidate fetches those
histories and replays them all against one Workflow bundle, reporting each
history's result; any nondeterminism fails the replay after every history has
been reported.

The unit tests and replay do not depend on the served namespace, so a preflight
runs them once for the whole rollout. It first proves the image and the
candidate's pollers in every served namespace, then runs the shared unit tests
and replay, then the pinned canary, any acceptance prerequisite and the stable
route in each namespace. Preflight changes no routing. Each phase writes a
`worker-release-phase` JSON line with its outcome and duration to the Job log.

The acceptance prerequisite proves that Scout beta routes the exact candidate.
When beta has already moved forward from an approved promotion, the Job carries
beta's settled acceptance record of the same set and image instead, as a rollback
carries the acceptance it restores.

After a guarded native sync succeeds, transport timeouts recording its completion
are handled by bounded, identical journal POSTs with fresh claim, operation and
frozen-selection checks. A committed acknowledgement is read back rather than
reposted. The native selection and sync are never repeated by this path; other
failures still retain quarantine.

The hourly `llm-billed-cost-hourly` schedule starts
`runLlmBilledCostReconciliation` on `monorepo-workflows`. Pause it before
repairing or replacing the Workflow bundle, then resume it only after a pinned
canary and one bounded scheduled run complete. The Workflow delegates the OpenAI
Costs/Usage and Anthropic Cost Report calls to the isolated `billing` Activity
queue, whose worker alone holds `OPENAI_ADMIN_KEY` and
`ANTHROPIC_ADMIN_API_KEY`. Live acceptance requires populated
`llm_billed_cost_usd` for both providers and a fresh
`llm_billed_reconciliation_last_success_timestamp_seconds`. The Prometheus rules
use `container="temporal-billing-worker"` for worker freshness, which is stable
across pod recreations. The retired `openai-complimentary-usage-hourly` schedule
is deleted at registration.

The billing worker sends observed daily charges to the gateway with the
dedicated billing-ingest credential. A provider report without a finality
signal stays provisional. The weekly `llm-billed-cost-weekly` schedule replays
62 UTC days to pick up corrections and checks the latest verified provider
balance per account for discrepancies. Enable the weekly schedule after a
scheduled hourly run successfully writes provider rows to the gateway.

Google Cloud Billing is an operator bootstrap. Apply the reviewed Google
OpenTofu stack to create the US dataset and the dedicated BigQuery reader.
In Cloud Billing, enable the standard usage cost export into the dataset
named by the stack's `billing_export_dataset` output. After the export table
appears, refresh the committed 1Password vault snapshot and set the fully
qualified `table` and the gateway's Gemini project ID as `geminiProject` in
the `googleBillingExport.connection` field of
`packages/homelab/src/platform-model.json`. Deploy the billing worker, then
read back the gateway's Google rows and compare them with the same Gemini
project in BigQuery.
The Cloud Billing export reports usage and applied credits. A verified
remaining credit balance still needs a separate balance observation.

Scout pollers are materialized from the frozen PostgreSQL worker pool. Native
baseline adoption retains exact observed host identities without qualifying an
old failed build as a new candidate. A new release selects a genuinely qualified
image and preserves every host still required by routing or open histories;
Git supplies no stable, candidate, or historical deployment image slot.

## Photon iMessage ingress

The control gateway mounts signed `POST /webhooks/photon` on the existing agent
task API server. Bootstrap requires `SPECTRUM_PROJECT_ID`,
`SPECTRUM_PROJECT_SECRET`, and `SPECTRUM_WEBHOOK_SECRET`. Missing all three
leaves the route unavailable; a partial set fails startup. Behavior uses the
typed `temporal-agent-chat-photon-enabled` and `temporal-agent-chat-photon-owners`
flags. Both default to closed admission: disabled and no permitted senders.

Native Spectrum HMAC verification covers the original body bytes and permits
five minutes of timestamp skew. The route awaits a completed Temporal Update
before acknowledging receipt. It accepts only allowlisted inbound text direct
messages. Conversation and command identities hash the project, space, and
message IDs; webhook registration changes do not alter deduplication.

Each conversation serializes commands behind its current selection and retains
up to 50 pending commands, 100 recent fingerprints, and 500,000 bytes of state.
Continue-As-New carries ordering and admission state after 100 settled commands.
Late timestamps receive a resend response without running inference. Commands
use the same syntax below; initial ordinary text requires an explicit `/new`.
New chats snapshot the existing iMessage provider/model flags.

Preparation and one-attempt reply delivery use `agent-chat-photon`; long
provider and duplicate-command waits use `agent-chat-ingress`. A failed or
ambiguous send leaves the checkpointed response in the command execution and
never automatically repeats inference or delivery. The SDK uses server-marked
retryable RPCs with its transport idempotency; the Workflow makes one send call.
Durability begins after gateway receipt. Photon can exhaust its finite webhook
retry window during an ingress outage, requiring the sender to resend.

Inspect `photonConversationState` for pending commands and ordering. Gateway
metrics `photon_webhook_total` and `photon_delivery_total` expose bounded outcome
labels without message bodies. Disabling admission lets accepted work settle.
BlueBubbles has been removed (no bootstrap, credentials, Activity poller,
admission flags, or Workflow definitions).

The pinned Spectrum 12.16.0 packages have declaration-only Bun patches. Core's
optional generic fields admit `undefined` with `exactOptionalPropertyTypes`;
iMessage derives its definition from its config return type instead of an
incompatible overloaded conditional type. Runtime SDK code is unchanged.

## iMessage commands

| Input                          | Operation                                                 |
| ------------------------------ | --------------------------------------------------------- |
| `/new claude <prompt>`         | Create and select a Claude Code chat                      |
| `/new codex <prompt>`          | Create and select a Codex chat                            |
| `/chats`                       | List recent chats from every transport and schedules      |
| `/use <chat-id>`               | Select any existing chat, including catalog-evicted chats |
| `/continue <chat-id> <prompt>` | Continue and select an explicit previous chat             |
| Ordinary text                  | Continue the selected chat                                |
| `/help`                        | Show command syntax and prompt limits                     |

Prompts are limited to 4,000 characters. New chats snapshot
`temporal-agent-chat-imessage-claude-model` or
`temporal-agent-chat-imessage-codex-model` according to their provider.

## Report mail configuration

The weekly dependency report resolves first-party deployment aliases to their
actual GHCR image repository and reads each immutable pinned digest. Internal
promotion evidence compares the application's baked `GIT_SHA` against GitHub
source commits, separately from upstream release notes. Images can inherit a
base-image revision label, so that label alone is insufficient first-party
build evidence. Missing build identity or upstream notes remains an explicit
evidence gap; promotion PR prose is not counted as build-change evidence.

The homelab audit preserves informational and suppressed alerts, merges matching
Prometheus and ledger conditions with both evidence references, and distinguishes
recovered failures from failures without proven recovery. A long-running Workflow
needs a stale pending task or repeated Workflow-task failures to become a stall;
quiet waits and recent Activity heartbeats remain informational.

Ops snapshots describe recent and running executions once per namespace and
execution chain. For a schedule with zero reported actions, an empty recent
history, and no running execution, the snapshot looks for one completion for
that schedule in the previous 24 hours before classifying it as never run.
The homelab audit reads all completions in that window to establish recovery.
The audit fetches up to 1,000 executions per visibility page. Production and
beta share eight concurrent read slots and a 45-second deadline inside the
snapshot collector's 60-second Activity budget. Direct audit callers use the
same bounded SDK scope.
Cancellation reaches the Temporal RPCs and queued reads. An incomplete
collection fails the source and preserves the last complete metric
observation.

The Ops snapshot packs the Renovate facet with gzip before crossing the
Activity boundary and restores its full typed contents before Hub ingest.
The other sources retain their independent collectors and retries. An
Ops Workflow patch keeps the original Activity sequence for earlier histories.

Ops digest Activity results retain the dashboard's `periodKey`, `status`
(`sent` or `skipped`), and `duplicate` outcome in Workflow history and results.
`sent` means the dashboard's mailer accepted the message; it does not establish
inbox delivery. Histories recorded by older workers contain only `kind` and
remain replay-compatible; no additional Workflow command is introduced.

The reports worker maps each `reportType` to its semantic `@sjer.red` sender and
recipient (`deps@sjer.red`, `ops@sjer.red`, `scout@sjer.red`, or
`reports@sjer.red`) and resolves `temporal-email-recipient` and
`temporal-email-sender` through typed configuration for each delivery activity.
Non-default Flags values override the per-family mailbox; defaults preserve
semantic homelab routing during a flag-provider outage.
Mail API credentials stay in 1Password (`MAIL_API_TOKEN`); service endpoints (`MAIL_API_URL`) are
reviewed homelab bootstrap settings. Workflow histories contain no credentials.

`temporal-daily-report-notifications-enabled` resolves per Activity and defaults
on in production; beta retains its declared targeting. When enabled,
the homelab audit and Scout queue-window daily schedules, plus the explicit
beta notification canary, use changed-condition mail.
Each run keeps its full immutable report under
`reports/observations/<namespace>/<type>/<schedule>/`; a baseline, changed
actionable condition, or recovery sends mail. An unchanged actionable condition
sends a reminder after seven days, while unchanged clear reports stay silent.
Known finding identities ignore changing observation counts; unknown findings
retain their text so a new failure cannot be hidden. Suppressed, recovered, and
observing findings remain in the archive without creating active conditions.

Conditional family claims serialize sends and skip decisions across runs.
A takeover settles the prior pending decision before evaluating the next report;
pending sends use their existing delivery lease and accepted receipt. The latest
completed observation also advances on a skip, so a delayed older condition
cannot replace a newer quiet recovery. Report delivery proxies use the shared
lease-aware retry policy so an immediate failure cannot exhaust retries
inside the claim's takeover window. An exhausted delivery fails the Workflow
without creating a synthetic collection-failure report; actual collector
failures retain their failure report. A patch marker preserves older recorded
failure paths during replay. Skips have explicit records and no Mail
message ID or acceptance time. The freshness monitor counts completed skips
separately from mail acceptance, using the report's original observation time.
Each family has a conditional latest-heartbeat index beside its immutable
receipt or skip prefix. Delivery retries repair a missing index without sending
again, and older acceptances cannot replace newer ones. The monitor validates
the indexed original record rather than trusting S3 modification time. Existing
history migrates in pages of at most 25 records per family per scan; until it
finishes, an otherwise missing or stale result is `indexing`, while a validated
recent record can already establish freshness. After migration, each scan reads
only the index and its original record for each family.
Manual reports, dependency checkpoints, digests, other canaries, and other schedules
retain their existing delivery behavior. Mail broker acceptance still does not
establish inbox delivery.

`daily-notification-policy-canary` is declared only in `beta` and starts paused.
After promoting a central Workflow candidate containing `runDailyNotificationCanary`
and deploying the reports worker with beta polling, trigger the paused schedule
twice with its declared `attention` input: the first run must have a real Mail
receipt and the second an explicit unchanged skip. Start the same Workflow in
`beta` with `condition: "clear"` to verify recovery mail. Inspect the immutable
reports, family state, skip record, and actual acceptance receipts; a completed
Workflow alone does not prove delivery. Keep recurring delivery paused during
this rehearsal. The Workflow rejects every namespace other than `beta`.

## Scout queue-window warnings

`refreshScoutQueueWindows` computes queue-window drift deterministically from
the `scout-prod` match lake. A `sparse-no-close` warning means an open-ended
window had no tracked matches in the lookback, which cannot distinguish an
ended mode from one tracked players skip. For each such warning the Scout
worker runs a two-call liveness check with `gpt-5.6-sol` through its
`OPENAI_API_KEY`: a web-search research call
(`scout.queue-window-liveness.research`) and a tool-less structured verdict
(`scout.queue-window-liveness.finalize`) of `live`, `ended`, or `unknown`.

The model only proposes. `live` is accepted only when a cited URL is a Riot or
League wiki page that the research call's own web search returned. An accepted
`live` warning becomes an `observing`/`info` finding and leaves the warning
fingerprint and consecutive-run streak, so a report whose sparse warnings are
all verified live is `clear`. `ended` and `unknown` stay active warnings;
`ended` adds an action to set the window's `end` in `queue-windows.json`. A
provider, transport, timeout, or structured-output failure records `unknown`
with its error class and fails the optional "Liveness verification (web
search)" check without failing the Activity. Results recorded before the check
existed carry no `livenessChecks` and render their original report.

## The Storm seasonal calendar

`the-storm-seasonal-calendar` runs `stormSeasonalCalendar` daily at 10:00
Pacific. It reads the same `seasonal.yml` as Paper and plans a reminder three
days before each event, a start notice, and a last-day notice. A season that
ends in January keeps the occurrence year of its December start.

Discord and in-game chat receive each notice. The `news` forum receives one
thread at the start under the configured administrator account. Receipts
include the Discord message ID, the forum thread URL, and the Minecraft
console outcome. A sleeping Minecraft server stays asleep.

To inspect the notices for a date, execute the Workflow with `dryRun` on the
`monorepo-workflows` queue in the target environment. The result contains the
planned copy and the occurrence year.

```bash
toolkit temporal --namespace prod workflow execute \
  --type stormSeasonalCalendar --task-queue monorepo-workflows \
  --input '{"dryRun":"2026-12-24"}'
```

The production Schedule starts paused until the Workflow, forum publication
Activity, and Paper broadcast command are deployed and the dedicated Discord
channel is verified. Publication also requires
`the-storm-seasonal-announcements-enabled` in `temporal/prod`.

## The Storm promotion task

### Reddit request outreach

`the-storm-reddit-outreach` runs `runStormRedditOutreach` every five minutes in
`prod`, on the existing workflow and promotion worker queues. Overlapping runs
and missed schedule ticks are skipped. It uses the signed-in
`storm-promotion-reddit` browser profile to scan MinecraftServer,
MinecraftSMPs, MinecraftServers, mcservers, Minecraft_Realms and smp in turn.
Only communities whose rules allow server advertising, or do not mention it,
belong on this list. MinecraftServerFinder is left out because its rules forbid
advertising on other members' posts; it remains a target for our own posts. The first
sweep starts with the last 15 minutes of posts. Later sweeps resume from
per-community checkpoints and catch up within 24 hours. New windows revisit
at least the past 30 minutes to catch late-visible posts and skip IDs with a
durable disposition.

The listing ceiling is 1,500 distinct posts per sweep. The default browser
budget is 12 listing pages, 20 first-time thread reads, and 60 page opens across
listing, rule, thread, and reply checks. The sweep spaces page opens by at
least two seconds and stops when it fills the remaining allowance of ten
replies per sweep and twenty-five per Pacific calendar day. Further conversations
remain manual.

Read-only outreach retries the same URL at most once when the browser service
reports that the site's name did not resolve, so no request reached the site. Both attempts retain
the account owner, cancellation, two-second spacing, and page-open budget.
Policy blocks, challenges, and rate limits still stop the read.
If a listing opens outside the allowed URL scope, the sweep records a browser
failure and moves on to the other communities. The affected scan window stays
open. Its next sweep starts on the first listing page with the original time
bounds and settled post IDs, so a rejected page cannot strand the scan or
cause a second reply. Account-wide challenges and rate limits still stop
the whole sweep.

OpenAI Decisions scores the match against community rules and the approved facts
in `src/activities/promotion/reddit-facts.ts`. A candidate needs a fit score
of at least 0.60, an explicit request for a server, support for every
hard requirement, and no deal-breaker. Server advertising and recruiting for
the author's own server, realm, or world never count as a request. The owner
treats no-PvP or PvP-off requests (PvP is a per-player toggle), relaxed play, a
small or medium community, Bedrock or crossplay, and plain or semi-vanilla
survival as met. Preferences such as "preferably" or "ideally" stay optional.
A separate deal-breaker answer declines cracked or offline-mode accounts,
a server outside North America, modded servers, other game modes such as
lifesteal or anarchy, and strict pure vanilla. An applicable rule against server
advertising, promotional replies, or owner advertising blocks outreach. A rule
only against bots or automated comments does not: the owner accepts that risk.
A rule against advertising on other members' posts does not block a reply to an
author who asks for a server. A sweep skips a community only when its rules
cannot be read. Silence or ambiguity about permission leaves an otherwise
eligible request available for drafting. A useful partial fit can qualify when
The Storm meets the main request and misses optional preferences. Adult-only
requests can qualify based on The Storm's adult audience. After the thread and account are checked, a separate
model writes a brief invitation with up to one supported detail. The reply
identifies The Storm as our server, followed by the invitation link. The
publisher skips exact repeat replies in the same subreddit within 24 hours.
Requests already answered by `the_storm_mc` and threads whose comments cannot
be fully inspected are excluded. Assessments are cached against the request,
community rules and approved facts. Edits or rule changes require a fresh
assessment.

`the-storm-reddit-outreach-enabled` and the typed JSON flag
`the-storm-reddit-outreach-settings` control this schedule's publishing separately
from directory promotion. They default on with the limits above, and unavailable
or stale flag evaluation stops publishing. Decisions and drafting share the
daily promotion spending ledger.

When Decisions returns HTTP 429, outreach saves a retry deadline before the
next sweep opens Reddit. It honors a future provider deadline and otherwise
waits 30 minutes. An explicit quota or project spend rejection defers scoring
for at least six hours. The next eligible sweep retries automatically. Check
the sweep audit for the reason and deadline. This limit is independent of
Reddit account cooldowns and the Pacific daily reply allowance.

The schedule starts paused for a signed-in preview. A workflow input of
`{ "preview": true }` uses a separate discovery checkpoint and returns drafts
without submitting replies. Run it again to verify incremental scanning.
To test an additional community, pass
`{ "preview": true, "subreddits": ["Minecraft_Realms"] }` to the same
workflow. This uses only the named feeds for that preview.
Sweep audits include listing pages, thread reads, total page opens, elapsed
sweep time, decisions, drafts, and the stop reason.

The Promotion panel shows per-subreddit coverage in each run's details. The
scan window counts fresh posts the sweep encountered, with totals for posts
scored (including cached assessments), skipped before scoring, or pending.
The pending count covers discovered posts that still need a disposition. An
incomplete window can also have unread pages and resumes at its checkpoint.
Completed windows reach the time cutoff or the end of the feed.
Run details also let operators open the observed posts and see each Reddit
link, fit score when available, outcome, and recorded reason.
A browser content block or an out-of-scope URL on an individual thread is
recorded in the audit. The sweep skips that thread and continues with the
remaining posts.

The private SeaweedFS Reddit dataset is rooted at
`s3://llm-archive/storm/promotion/v1/prod/reddit-outreach/dataset/v1/`.
Each partition uses `day=YYYY-MM-DD/mode=live/run=<encoded-occurrence-id>/`
or `mode=preview`. Listing objects contain every row returned by an existing
listing read. Thread objects add the body and comments already loaded when the
sweep opens that thread. Decision objects carry model answers keyed by post ID.
Join the observations to sweep audits by occurrence and post ID. The archive
retains repeat observations and inherits the bucket's 365-day retention.

To replay a Pacific day, download its live partition under
`observations/` in a local snapshot directory and the matching individual
`reddit-outreach/sweeps/<encoded-occurrence-id>.json` objects under `audits/`.
The corresponding `reddit-outreach/sweep-days/YYYY-MM-DD.json` lists its
occurrences. The replay also accepts historical snapshot JSONL files, optional
review labels for known outcomes and cross-posts, and saved draft inputs and
outputs. It uses archived model answers and makes zero network calls.

```bash
bun packages/temporal/scripts/promotion/reddit-eval/replay.ts \
  --snapshot /path/to/snapshot --day 2026-11-25
```

Per-post claims and Pacific daily reservations are conditional object-store
writes. Uncertain submissions and filtered replies consume allowance and cannot
be resent automatically. Existing Reddit promotions and outreach share the
account lock and cooldown. A Reddit rate limit stops browser work for both.
The worker honors an observed retry time or backs off from 30 minutes up to six
hours. Signed-in reply work uses Old Reddit. After a login hold, scheduled sweeps
can recheck the existing profile read-only at most every 30 minutes. A Reddit
server error page never counts as a sign-out; the sweep skips that community. After a
challenge hold, scheduled sweeps attempt up to three backed-off read-only probes
on Old Reddit (1h, 2h, and 6h) before leaving the hold strictly operator-owned.
A successful signed-in feed read releases the hold and writes a restoration audit.
Each hold records its triggering source, signal, message, and sanitized URL in
`reddit-outreach/account-hold-detail.json` (surfaced in Hub `/promotion`), and
sustained holds alert via `StormRedditOutreachAccountHold` after 30 minutes.
When Reddit needs a fresh login or presents a persistent security challenge,
restore the signed-in profile, then start `restoreStormRedditAccount` on
`monorepo-workflows` in `prod` with `{ "reason": "..." }`. It verifies a
signed-in read before clearing the hold.
An account can show no login hold and still be busy. Sweeps and standalone
jobs check the exact owning Temporal run before recovering a claim. A closed
browser read or session check can be released immediately. A standalone post
also needs a matching target record with no uncertain submission. If that
run still owns the target, recovery conditionally clears its target lock first
so a late submission cannot pass the ownership check. A reply needs a settled
reply record and an unlocked matching target. Recovery preserves holds and
cooldowns and releases only the account version it inspected.

If a run stays busy, inspect the owner in `reddit-outreach/account.json`,
the corresponding Workflow history, and the target and reply records. A
timeout alone cannot establish whether a submission happened. Uncertain
submissions, unrecognized owners and missing evidence require inspection.
Comment verification
requires the exact author, parent post, content and creation time on a public
comment permalink; the author's signed-in view is insufficient. Sweep audits
and reply receipts live under `storm/promotion/v1/prod/reddit-outreach/` and feed
the existing daily promotion report.

To verify an uncertain submission, start `reconcileStormRedditReply` on
`monorepo-workflows` in `prod` with the post ID and exact comment permalink
(`{ "postId": "...", "commentUrl": "..." }`). It reads the original send
checkpoint and the public comment, then settles the receipt if they match.

### Promotion executor

The caller selects a target, action, approved content and timing before invoking
the promotion executor. The LLM discovers the current interface, performs that
assignment once, and records the site's actual response. Posting-policy and
cross-community cadence decisions belong to the caller. There are no
per-site login scripts, generated CSS selectors, posting-rule regex parsers, or
required preflight/publish/verify tool sequences.

Each run receives `task.json` with its target and mode, `content.md` with approved
copy, `history.json` with the latest 50 attempts' metadata, and
`previous-run.json` with the preceding assessment and prepared content.
`maintenance.md` context includes the human inventory and recorded manual actions,
excluding the account locator section. Manual receipts retain their stated date
precision and serve as optional reference for locating existing placements.
The [target manifest](../the-storm/promotion/targets.json) and approved copy are bundled
into the worker image. Original page baselines remain in private object storage.
The complete ledger remains available to the runner.

Browser work uses the first-party [browser service](../browser/README.md)
through `BROWSER_INTERNAL_URL` and `BROWSER_TOKEN_TEMPORAL`. The token opens only
`storm-promotion-*` profiles and the `storm-public-<uuid>` profiles that
signed-out receipt checks create and delete. An action error states whether the
page saw any input. Unless it says no, promotion treats the effect as possibly
sent and never repeats it.
`BROWSER.md` documents native browser navigation, scoped scanned snapshots,
element references, attributes, screenshots, and actions. The agent chooses its
own controls and sequence; native input references work inside web components.
The small connection helper scopes operations to the target's persistent profile.
Each standalone Reddit assignment uses its own title, body and community's
composer. An incomplete signed-in composer or a submission-only challenge
stops that assignment. Other communities and reply sweeps can still use the
account. A confirmed logout, account challenge or rate limit applies across
the account. Before claiming it, a post can release a stale read lock only if
Temporal confirms that the owning read has closed.

After publishing directly in the browser, keep that destination paused until
you verify its public receipt. Use `toolkit promotion resume TARGET --not-before UTC_ISO`
with the earliest safe time including the community interval and buffer.
This records the deadline without inventing a workflow receipt. It also
acknowledges a previously filtered attempt for that specific destination.

The account aims for one public scheduled Reddit post a day and sends at most three,
counting removed and unconfirmed ones. Each sweep picks two due
communities: the one that waited longest posts first, and the one with the best
share of posts that stayed up is the backup. The backup starts an hour later. It
opens today's post in a signed-out browser and stands down when that post is
still public and listed in its community. A post held for moderators opens by its
link but is missing from the community's feed, so it counts as removed. The backup
posts when the first run failed, was not confirmed, or was removed. Manual runs skip this limit but keep each community's interval.

The agent only has to open its new post. The post's public page then decides
whether the attempt is recorded as published or removed, whatever the agent
reported.

Reddit receipts are checked independently in a new anonymous profile. Its browser
instance is stopped and its profile is deleted by the returned profile ID after
verification, including failure or cancellation. Persistent signed-in profiles
retain their existing tabs and sessions.
Credential placeholders let the agent choose username, optional saved email, and password inputs while the
parent supplies their values privately. A disabled sign-in control can be
inspected and corrected; an actual or ambiguous sign-in submission is not retried.
Google's separate identifier and password stages each permit one observed Next
submission after the corresponding private credential is filled. This permission
is restricted to `accounts.google.com`; ordinary form continuations stay blocked.
The additional `captcha.ts` helper solves supported response-field reCAPTCHA v2
and Turnstile widgets without submitting the page.
When a detected widget still lacks a response, login submission returns
`captcha_required` before dispatch and preserves the one allowed login attempt.
The agent solves the challenge, inspects the form, and submits the login once.
Before creating a paid task, it checks whether the current response fields are
already populated. `alreadyStaged:true` reports that state without exposing a
response value or buying another solve. A challenge iframe can remain present
after the native widget completes; its presence alone is not a blocker.
Paid results are cached privately for the current widget and browser document.
Repeated calls return the same task and `reused:true` without another charge.
If applying a solved response times out, the next call retries application of
that cached result. An ambiguous provider failure is retained instead of
silently buying another task. A new document or changed widget gets a distinct
cache entry and remains subject to the occurrence and monthly budgets.
The agent must report an unresolved required CAPTCHA as blocked.
`bun captcha.ts` also handles a Cloudflare interstitial that does not clear by
itself. The agent must inspect the resulting page to establish actual access.

`runStormPromotion({ targetId, mode })` accepts `run`, `preview`, or `reconcile`.
The stable Workflow ID is `storm-promotion/<targetId>`.

The production dispatcher uses Pacific sweeps at 08:00, 12:00, 16:00, 18:00
and 20:00. The 18:00 sweep picks up daily sources whose 16:00 run failed or whose
cooldown had not ended.
Daily and less frequent sources are assigned in the 16:00–20:00 window;
a durable Workflow timer waits for a source's recorded cooldown within that
window. Fast sources allow at most four attempted publications per Pacific day.
These limits never shorten a native or subreddit-specific cooldown.
The `promotion-core-hours-v1` patch preserves earlier dispatcher histories.

For a manual report-delivery acceptance check, start the no-argument
`reportStormPromotionAcceptance` Workflow. It uses the daily collector and
delivery path with the distinct key `storm-promotion/acceptance/<run-id>`, leaving
the scheduled daily delivery key available. This sends a report to the existing
report recipient; inspect an uncertain outcome before starting another run.

```bash
toolkit temporal --namespace prod workflow start \
  --workflow-id "storm-promotion-report-acceptance-$(date -u +%Y%m%dT%H%M%SZ)" \
  --type reportStormPromotionAcceptance --task-queue monorepo-workflows
```

The promotion worker exposes authenticated, read-only status on port 7343.
The Hub server proxies `/api/v1/promotion`, `/history`, and hash-addressed
`/evidence/<id>` requests to the `promotion-status` Service using its existing
parent-only `OPS_INGEST_TOKEN`. The normal Hub client renders `/promotion`.
Status reads do not initialize target state or release duplicate-prevention holds.
Each scheduled sweep journals all selected and skipped sources; targeted
previews and reconciliations retain their own scope and effective mode.
The overview carries each source's last 30 Pacific days of activity, bucketed
from recorded attempts and the retained batches; `runDetailFrom` names the
oldest day those batches still cover.

### Weekly player news

`the-storm-weekly-news` runs Tuesday at 09:00 Pacific. It pins the public
monorepo main revision, checks the complete prior eight-day commit window,
and uses the promotion model and spend ledger to identify player-facing
changes. The private draft records supporting commit IDs in its evidence
fields. Draft validation rejects those IDs in player-facing copy. Draft language
describes work in progress when Git is the only release evidence. A successful
scan with no qualifying change creates no draft. Failed scans retry against
the same pinned cycle on up to two subsequent days, and the next weekly scan runs
regardless.
Schedule reconciliation clears the original rollout pause and preserves
operator holds.

Review drafts through the daily promotion report or the operator-authorized
Hub API via Toolkit:

```bash
toolkit promotion news list
toolkit promotion news show 2026-11-24
toolkit promotion news revise 2026-11-24 --revision <digest> --target pmc-forum --copy-file <file>
toolkit promotion news approve 2026-11-24 --revision <digest> --target pmc-forum
toolkit promotion news reject 2026-11-24 --revision <digest>
```

The Hub requires its trusted Tailscale operator identity. The worker stores
the selected destinations, exact copy revision and reviewing operator. Each
destination must also be on the promotion allowlist. The independently
scheduled publisher uses the existing source owner, cooldown, and evidence
guards and settles each receipt separately. `toolkit promotion news resume-scan`
clears a recorded failure streak.

`the-storm-promotion-enabled` defaults off and settings default to an empty
source allowlist. `dailySpendUsd` defaults to 5 and cannot exceed 5. Recorded
AI charges and CAPTCHA reservations stop admission of additional paid tasks;
unknown provider usage also stops admission. This is an operational spending
stop, not a provider billing ceiling. Setup failures before generation record
zero usage. The worker bootstraps the isolated outreach Discord daemon from
its assigned login, verifies its identity, and withholds vault and inference
credentials from that child process.

The one-time history handoff utility reads local SQLite in read-only mode:

```bash
bun packages/temporal/scripts/promotion/production-handoff.ts
```

`--state-dir` selects a different local ledger. Applying additionally requires
`--apply`, `TEMPORAL_NAMESPACE=prod`, publishing disabled, and the existing
authenticated object-storage/flag environment. The `--apply` CLI initializes
and closes the flag provider using the existing `FEATURE_FLAGS_MODE`,
`FLAGS_URL`, and `FLAGS_DEPLOYMENT` bootstrap; dry runs do not
connect to it. The importer refuses active
local owners and conflicting production state. It preserves pauses, cooldowns,
and unresolved effects, uploads content-addressed evidence, then records a
completion digest. An interrupted identical import can resume; an existing
different completion digest cannot be replaced. Stop local publishing before
handoff and keep it stopped while production owns the ledger.

For a local dry run, start the local browser daemon
(`toolkit browser daemon start`) and run from the repository
root with the enrolled 1Password service account:

```bash
scripts/onepassword/with-service-account.sh op run \
  --env-file packages/temporal/scripts/promotion/preview-local.env.references \
  -- env -u OP_SERVICE_ACCOUNT_TOKEN bun packages/temporal/scripts/promotion/preview-local.ts \
  pmc minecraft-serverlist reddit-mcservers
```

For persistent local development, use `scripts/promotion/local.ts` instead of
the disposable preview command above. It invokes the same executor and tools
without connecting to a Temporal server or starting a schedule. `run` means a
real external action even though execution is local; invoke it only for the
targets the operator requested.

```bash
bun packages/temporal/scripts/promotion/local.ts import-history \
  --history packages/the-storm/promotion/manual-history.json
bun packages/temporal/scripts/promotion/local.ts status --all
scripts/onepassword/with-service-account.sh op run \
  --env-file packages/temporal/scripts/promotion/preview-local.env.references \
  -- env -u OP_SERVICE_ACCOUNT_TOKEN bun packages/temporal/scripts/promotion/local.ts \
  preview pmc
```

Replace `preview pmc` with `run pmc` only when a real bump is requested. Multiple
explicit IDs or `--all` select a sequential batch. The canonical `targets.json`
includes Discord, Reddit, forums, directories and onboarding blockers; passing
the old supplemental inventory is unnecessary. `pause`, `resume`, and
`reconcile` accept exact IDs. Resume clears the failure streak but retains posting
history. Reconciliation never sends a new promotion; a live prior process
cannot be displaced. Discord reconciliation currently searches the latest
30 channel messages and reports a blocker when the receipt is outside that window.

A transient pre-submit failure leaves the source retryable in a later sweep
after bounded backoff. After failures on each of three consecutive Pacific
calendar days, the target retries once a day and raises one alert for the whole
outage. It never stops by itself. A verified success resets both streaks. Previews,
cooldown skips, provider budget stops, cancelled runs and unsuccessful read-only reconciliation do not count as failed
executions. Repeated delivery of one outcome counts once. Older saved counts
without dates cannot establish the daily streak.

An uncertain publication blocks a new write immediately. The dispatcher permits
two prompt read-only reconciliation checks and then at most one per day while the
effect is unresolved. Once the target's normal posting interval and buffer have
passed, the next sweep records the action as `unconfirmed`, releases a closed
owner's lock and lets the target post again. The worst case is one extra bump or
post, one full interval later. Two unconfirmed actions in a row raise an alert.
Approved news is never sent twice: an unconfirmed attempt still counts as its
submission. A filtered publication requires review of the removal, except on
Reddit: its filters act on single posts, so that community rests for seven days
and then becomes due again.
After that review, `resume <target>` acknowledges the affected occurrence.
Resume clears the failure streak while retaining receipts, cooldowns and
unresolved attempts. Explicit pauses remain independent of these checks.

DISBOARD native `/bump` runs in The Storm's dedicated `#disboard` channel
(`1572427947535507577`) rather than `#general`, retaining DISBOARD's confirmation
messages in-channel as audit history without generating deleted-message ghost
notifications in general chat. Historical `cleanup/` records from earlier
`#general` runs remain readable in status summaries.

View local progress without credentials or a Temporal server:

```bash
bun packages/temporal/scripts/promotion/dashboard.ts
```

The local Ops page at `http://127.0.0.1:7342/promotion` reads the same SQLite
state and retained reports. The default view summarizes the latest full run,
with working, disabled and attention groups; follow-up retries and corrections
remain in history without replacing that run. Confirmed recoveries count as
success; only unresolved failures keep the run in the attention state.
New executions record full/selected scope, queued sources, phases,
heartbeats, typed controller skips, and terminal outcomes. Confirmed effects
remain authoritative in the existing attempt journal; a dashboard or reporting
failure never authorizes repeating a publication. Preview, real publishing,
reconciliation and reply cleanup are displayed separately. Older reports retain
unknown metadata where no mode or exact execution timestamp was saved.
The dashboard is read-only and independent of the runner. See the Hub README
(`packages/alert-dashboard`) for ports, storage options and access from another machine.

State defaults to `~/.local/state/the-storm/promotion`; `--state-dir` selects a
different directory. SQLite conditional writes retain attempts, ownership,
pauses, and both budgets between invocations. One executor may run at a time;
status and pause remain available. Import is idempotent and filtered receipts
pause only their target. Before the first real action on a target, import its
manual history. The checked-in seed comes from recorded receipts through
November 3, 2026; import any newer manual activity before a run.

`--settings FILE` accepts typed JSON with `model`, `maxSteps`, `timeoutMinutes`,
`dailySpendUsd`, and `monthlySolverUsd`. Defaults are the configured Luna model,
80 tool steps, 15 minutes, a $5 daily recorded-spend stop for AI plus CAPTCHA
in America/Los_Angeles, and the existing $10 monthly CAPTCHA ceiling. The runner
checks recorded spend before each task and records reported token usage afterward.
Missing usage stays unknown without a hypothetical charge. This is an operational
spend check, not a provider billing guarantee. The older disposable
preview command below does not share this ledger; use the persistent command
for development runs. `--mailmate` enables only the gated BuiltByBit code tool.

Each batch writes private `runs/<batch-id>/summary.json` artifacts and browser
receipt PNGs. Discord receipts currently retain structured native readback JSON;
rendered Discord screenshots remain part of operator acceptance. No cluster
deployment, email delivery, or unattended schedule is activated by these commands.

The disposable preview above uses the local browser configuration, real LLM and stored logins, with
in-memory task state and no Temporal server or production ledger. It prints
private temporary paths for the structured results and browser diagnostics.
The agent inspects the assigned execution path rather than conducting an
eligibility review. The references file
contains only 1Password locators; credentials are injected in memory.
Add `--mailmate` to a local BuiltByBit preview to enable private email-code fill.
It requires `python3`, `rg`, and the locally synced MailMate message directory.
The parent accepts only a provider confirmation email addressed to the stored
account and dated after the current run began. Codes stay in parent memory,
expire with the verification context, and permit one observed confirmation.
The fill tool accepts only the BuiltByBit account on its `/login/two-step` page.
The Codex task uses a native permission profile that denies direct reads of
the MailMate directory, including through symlinks; the parent code reader
retains access. Its Unix socket remains reachable from the task workspace.
This does not restrict ordinary network access. No mailbox access is enabled
for deployed workers. Check the parser with
`python3 packages/temporal/scripts/promotion/mailmate-code.test.py` and the
native macOS boundary with
`bun packages/temporal/scripts/promotion/verify-code-gate.ts` (synthetic mail only).
Use `--all` instead of target IDs to inspect every assigned target. Pass a
pending directory's exact ID to check the original listing or its onboarding
form. Pending and `inspect` assignments can qualify access in preview.
An optional
`--inventory /path/to/targets.json` adds schema-validated placements for local
inspection without changing production targets or schedules. Duplicate IDs fail.
`--profile <existing-profile>` can inspect an existing signed-in browser profile
in preview only; it does not prove that the deployed per-account profile is ready.

For BuiltByBit device verification, keep `builtbybit` off the production
allowlist during qualification and verify that `storm-promotion/builtbybit`
has no running owner. Run the local preview on the Mac with
`--hosted-builtbybit --mailmate builtbybit` and inject
`STORM_PROMOTION_HOSTED_BROWSER_TOKEN` from `BROWSER_TOKEN_TEMPORAL` in the homelab
`browser` 1Password item through the service account. This selects the persistent
`storm-promotion-builtbybit` profile on the hosted browser service. MailMate lookup
stays on the Mac, restricted to a new BuiltByBit message for the account.
The preview performs no promotion action. Before enabling the destination,
run a normal production preview and verify that it can reach the native bump
control using the persisted session.
The transport clicks native navigation links after validating their destination;
this preserves account menus and client-side routing. Effect URLs and effect
links remain guarded. On a headed profile, cleanup keeps its last tab on the
assigned landing page so closing the last window cannot strand the instance.
Other tabs are preserved; headless task tabs are closed normally. Cleanup checks
that a closed task tab has disappeared before returning.

Credential enrollment also uses the service account exclusively. Run
`scripts/promotion/enroll-logins.ts --bindings <bindings.json> --apply` through
the repository's service-account wrapper. Each non-secret binding contains
`account`, an `op://<vault-id>/<item-id>` reference, `backend: "service-account"`,
`hosts`, and optionally `expectedUsername`. Custom credential fields use an
explicit `fields` mapping with `username`, `password` and optional `email`/`otp`/`session` labels.
The `discord` login uses `session`, the outreach account's saved session token.
Once enrolled it is the only credential the worker uses: it never falls back to a
password login, which Discord challenges when it comes from a new place. Enrolling
again without a `session` label keeps the saved one. When Discord refuses the login
for a reason only a person can clear (expired session, captcha, restricted account),
all Discord targets share one "Jerred: sign in" alert and keep retrying daily.
To clear it, sign in to `the.storm.mc`, store the new token in the source item's
session field, and enroll again.
An enrolled OTP field contains its `otpauth://totp` URI; the parent generates and
privately injects one code into an observed verification input, then permits one
verification submission. Seeds, codes and solver tokens stay outside agent output.
The script validates all sources,
updates the encrypted login map through an inherited pipe, and checks readback.
It never falls back to desktop 1Password. Inaccessible items remain blocked.

Local Discord previews use an isolated toolkit userbot daemon, selected by
`PROMOTION_DISCORD_SOCKET`. Each supplemental target pins `discord.guildId`,
`discord.channelId` and `discord.username` matching its URL. The bridge checks
the actual user identity, guild/channel and permissions before exposing reads.
The model receives `discord.ts` and `DISCORD.md`; its message or slash-command
tool records one proposed payload without calling Discord's publication APIs.
Slash assignments additionally pin `discord.slash` with `botId`, `command`
and `args`. The bridge reads the guild's native application-command index and
checks application-command permission before preparing the exact assigned
payload. Missing commands or permissions fail rather than producing a preview.
It also checks native default permission bits and application/command overrides.
Commands without required bits or overrides can be prepared by an ordinary
member. Configured custom overrides currently fail closed for explicit resolution.
This verifies Discord's reported requirements, not the bot's response to an
interaction; no interaction is sent during preview.
Mixed bot/user daemons and account/destination mismatches fail. Discord live
execution is disabled; production Discord placements remain manually maintained.
Use `--inventory packages/the-storm/promotion/preview-targets.json` with explicit
Discord target IDs for a Discord-only local preview. `--all` also includes the
default browser targets.
Start that daemon with `scripts/promotion/start-discord.ts` through the same
service-account `op run` injection and `env -u OP_SERVICE_ACCOUNT_TOKEN` boundary.
It uses the login-map account `discord`, verifies `the.storm.mc` in the isolated
session, and refuses unrelated identities. Missing credentials fail without
desktop lookup. The script prints the socket path for `PROMOTION_DISCORD_SOCKET`.
For an enrolled authenticator, the parent derives a current TOTP from the login
map and injects only that code into the bootstrap. The daemon exchanges it once
when Discord requests MFA, then removes the injected credentials. Enrollment
and recovery codes remain in 1Password.

| Operator command                           | Result                                                             |
| ------------------------------------------ | ------------------------------------------------------------------ |
| `toolkit promotion status [target] --json` | Saved history, ownership, pause state and schedule deadline        |
| `toolkit promotion preview <target>`       | Prepare without publishing; permit budgeted access CAPTCHA solves  |
| `toolkit promotion run <target>`           | Execute the caller's selected action once and record the outcome   |
| `toolkit promotion pause [target]`         | Block further promotion mutations                                  |
| `toolkit promotion resume [target]`        | Resume inspection; uncertain effects still wait out their interval |
| `toolkit promotion reconcile <target>`     | Inspect a prior uncertain effect without creating another          |

`toolkit promotion resolve-absence` records `no-action` for one uncertain
occurrence after independent review. It accepts an authoritative last-bump
watermark or a retained Reddit composer snapshot and native browser audit that
prove the flair control failed before dispatch and later writes were rejected.
The evidence schema is `@shepherdjerred/ops-model/promotion/absence-resolution.ts`.

`toolkit promotion resolve-bump-receipt` verifies a reviewed MinecraftServer.Buzz
or BuiltByBit bump. Buzz uses the official listing watermark. BuiltByBit uses
the original archived browser evidence, which must capture the native Bump
click and subsequent confirmation on the same thread. The control worker
checks the confirmation against the original Activity’s start, effect
checkpoint, and completion. The evidence schema is
`@shepherdjerred/ops-model/promotion/bump-receipt-evidence.ts`.

Both commands use matching toolkit and Temporal control-worker releases. They
read closed owners, bind the exact evidence to the reviewed state ETag, write an
immutable audit, and attempt one conditional state update. The resulting target
is paused and its cooldowns are preserved. A repeat plan with the same resolution
ID and evidence reports `already-applied` when the audit and state agree.

`toolkit promotion allocate-ai --file FILE` performs a native read-only plan for
one closed execution whose AI ledger entry has unknown exact usage. The strict
request schema is `@shepherdjerred/ops-model/promotion/ai-allocation.ts`.
An independently reviewed provider aggregate must cover the whole generation,
including the exact provider identity and model. Legacy rows without a model
require historical model evidence. Apply uses the plan's ledger ETag and row
digest and computed audit identity for one audited CAS. A changed price requires
a new reviewed plan. It preserves `chargedUsd: null` and exact usage as
unknown, while counting the conservative allocation against the existing budget.
Unallocated unknown entries are surfaced in spend summaries without blocking
execution. This control command never starts an agent or publishes a promotion.

For a native owner bump, the executor uses the existing listing's bump control
and records acceptance, rejection or an explicit site cooldown. It does not need
an independent historical eligibility proof before attempting the selected bump.
Preview inspects that path and stops before the effect; it cannot prove acceptance.
Reddit replies use `old.reddit.com`. Standalone Reddit posts use the modern
composer, which the agent works by clicking, or by focusing controls and pressing
keys. It decides
how to choose the flair and fill the post. Those steps never create a submission
checkpoint. Pressing Post does, and a run may do it once. A preview can choose
flair but cannot fill or post. The existing account, challenge, and publication
checks still apply.
The caller supplies appropriate approved content, including substantive news
when selecting a forum news action.

The runner retains ownership locks and checks publishing configuration, pauses,
stored deadlines, the manifest's minimum interval and its persisted 15–30 minute
buffer before starting an executor. It rechecks the saved schedule before
forwarding a browser mutation and checkpoints possible effects.
An interrupted or ambiguous effect remains uncertain and blocks another run
until the target's posting interval passes.
A completed inspection involving form interactions but no visibility action is
recorded as `no-action`, which does not count as a post. The LLM chooses browser
interactions to accomplish the assignment; the runner does not encode website
flows. The caller remains responsible for account/community-wide policy and
cadence; the dispatcher's saved target deadline is not a complete policy engine.

The final structured result contains the execution outcome, evidence, prepared
copy and any receipt. The executor supplies `nextEligibleAt` only when the site
actually supplies a deadline; the runner computes normal scheduling after a
successful receipt. The runner reads back a claimed receipt and
captures its screenshot; a verified receipt needs new remote confirmation.
Receipt readback independently refreshes the last successfully inspected region
on the same URL, allowing bounded captures on large pages. Quote and freshness
checks decode native node text and retain support for older plain-text baselines.
Non-bump confirmation must match content actually entered during this run.
Reddit additionally requires a fresh visible post permalink and original
publication timestamp. A failed or filtered post still counts conservatively.
The saved outcome carries context into the next run. Browser diagnostics retain
endpoint/action/ref/error metadata without credential values.
Agents return evidence as `{ observationId, ref }` selections from successful
snapshots. The parent resolves immutable captured nodes to their exact URL and
text; foreign observations, empty nodes and model-authored quotes are rejected.
Draft receipts contain only `{status, observationId, ref}`. The parent derives
the URL and receipt quote from that captured node, then
independently rereads the live page before settlement. Persistent confirmation
text avoids transient toasts and adjacent countdown nodes changing during readback.
The parent also binds receipt occurrence IDs: a real run uses its claimed ID;
read-only reconciliation requires exactly one uncertain attempt for the assigned
target and settles that original ID with `performedAction: false`.
Browser `control-state` reports rendered/enabled and viewport state. Hidden or
disabled click targets fail before dispatch without poisoning the publishing
guard. Unknown post-dispatch errors retain the uncertainty lock.
Inspection errors before dispatch are also explicitly safe to recover from;
viewport state is null when the native endpoint does not report it.
Snapshots retain native hierarchy depth and element tags so the executor can
select an enclosing visible element when text-node inspection fails.
Navigation checkpoints retain each newly visited page's pre-mutation baseline, while an
existing page's original baseline remains immutable.

Known Discord receipt messages are fetched directly by ID for fresh readback,
so later channel activity does not hide an older confirmation.
Discord status/read operations supply equivalent references. Stored results
retain the URL/quote format. Failed runs retain the rejected draft, captured
observations and redacted tool trace under private `diagnostics/` keys, including
local preview artifacts. Historical notes cannot stand in for captured evidence.
Local previews also retain redacted frozen observations for structured blocked
results, so an authentication error can be inspected beyond its generic heading.

Preview blocks promotion clicks, form edits, Enter submissions, action URLs and
receipt settlement outside the prompt. Budgeted CAPTCHA solving is available;
the local suite shares one solver budget and reports reservations, actual costs
and unsettled charges. A staged response token need not change the visible
checkbox; site acceptance remains unverified until an authorized submission.
Ordinary form callbacks never run automatically. Captured Cloudflare
interstitial callbacks may complete security navigation. Every promotion tab
captures a widget's parameters through a script that runs before the page's own,
in each document, so the paid solver also covers managed challenges that render
at once.
Preview permits
navigation, screenshots, scrolling, native read-only search inputs and one
stored-credential sign-in. Message composers remain blocked.
Preview also permits observed tabs and menu disclosures using their native
accessibility metadata while blocking submit/reset and effect controls.
Browser requests
are serialized within each run, and controls use the refs from its current
snapshot rather than silently taking another snapshot during credential fill.
Reconciliation permits private stored-credential authentication for inspection,
but never creates another promotional effect or buys a CAPTCHA task. These modes use the
same task-driven agent and browser connection as a publishing run.

The `the-storm-promotion-enabled` flag defaults off. Typed
`the-storm-promotion-settings` selects targets, model, step/time limits and solver
allowance; defaults are an empty target list, 80 steps, 15 minutes and $10 monthly
solver spending. Both declared Schedules start paused. An authenticated publishing
canary and its receipt are separate acceptance requirements before activation.

The dispatch schedule selects 08:00, 12:00, 16:00, 18:00 and 20:00 Pacific sweeps.
Daily and less-frequent sources use 16:00–20:00, with durable Workflow timers
waiting for a stored cooldown within that window. Scheduled actions recheck the
window before mutation. Source cooldowns and four-attempt daily limits remain
additional constraints. Production AI usage uses a shared daily spending stop
(default $5 including recorded solver charges); unknown prior usage stops new
paid work. This is an admission stop, not a provider-side billing guarantee.

Namespace-separated SeaweedFS state holds assessments, run audits, attempts,
evidence and solver reservations. The dedicated 1Password item supplies the
solver key and account-keyed login map; profiles are named
`storm-promotion-<account>`. Browser, solver, storage, site-login and report
credentials stay outside the provider subprocess. The separate promotion worker
uses the shared agent runner. Daily reports and deduplicated actionable alerts
use the existing reports worker and Mail recipient. Production Discord tasks
bootstrap the isolated outreach daemon through the packaged toolkit. They pass
only the outreach login and one current TOTP into that child. Approved variants
are supplied as JSON and checked before dispatch; rate limits reject rather than
queue retries, and a disconnected writer terminates its isolated daemon.
An SDK-confirmed cooldown on the initial Discord write is returned with its
deadline and saved as a deferral without a publication receipt. The recorded
native deadline takes precedence over the model's result. An error during
readback after a possible acceptance, or an unclassified transport failure,
retains the uncertain-effect hold; neither path permits a second write in that
occurrence.
Publishing still requires the production flag and a target allowlist; these
source capabilities do not establish production deployment or live acceptance.

### Daily dependency upgrades

`renovate-ranking-daily` ranks the repository's dependency updates at 03:15
Pacific. The repo worker runs a read-only Renovate CLI lookup on an exact
`main` revision using the package rules in `renovate.json`. It checks release age,
OSV package advisories, and CVE/GHSA identifiers in in-range GitHub release notes
and records the ranked snapshot in `renovate-ranking/v1/latest.json`.
Hub shows the scan revision, lookup coverage, the last attempt, and the last
usable snapshot when a scan fails.
A failed command is reported by a fixed reason: no space left on device, killed
or out of memory, frozen lockfile mismatch, authentication failure, network or
registry failure, or an unrecognized cause. The reason appears in the Temporal
failure and in the last attempt. Command output is never forwarded because it
may contain credentials. Dependency installation retries only network failures.

Renovate leaves some Docker updates undated. The ranking dates those from
Docker Hub's anonymous tag API, but only while the tag still names the exact
proposed digest; images whose digest cannot be matched stay `unknown` and
ineligible. Declarations of one package that move between unrelated versions
rank as separate candidates, unless a `groupName` rule keeps them together.

Renovate's bun manager does not read `bun.lock`, so it reports no update while a
newer version still fits the declared range. The ranking compares each Bun and
root catalog range with `bun.lock` and reads the public npm registry for the
newest stable version that passes the age policy and the disabling package
rules. These lockfile-only updates are shown but never published automatically.
A failed registry read names the package and marks coverage partial.

The same scan hashes the unversioned Plutonium updater against the checked-out
catalog. A changed digest or size appears as a manual reminder; an unavailable
download marks coverage partial and retains an unresolved prior observation as
stale. This supplemental artifact check does not provide a Renovate release
version or publish an update.

`renovate-delta-enrichment` reads that queue every 30 minutes. Hub groups
compatible options for the same dependency and installed version, then shows
the highest version that passes the age and evidence checks. Manual upgrades
qualify after those checks and carry a Manual label. The details show other
targets and their status. Enrichment summarizes the selected range once and
includes intervening releases. Hub marks partial or unavailable notes.

The hosted Dependency Dashboard issue is independent of tracking. Before
removing the Mend installation's access to this repository, verify a fresh
production ranking, compare actionable updates with the hosted dashboard, and
confirm the selected ranges and evidence in Hub. Read back GitHub repository
access and run ranking and enrichment again after removal. Restore the repo
grant if tracking regresses. Use the same `renovate.json` for first-party
lookup and add a scoped rule and explanation when excluding a declaration.

`renovate-bundle-dispatch` drains the same backlog as Woodpecker has room.
Updates needing manually coordinated assets, checksums, or companion changes
remain visible as reminders and are excluded from automated bundles. This
includes XenForo, Storm plugins, the migration regex oracle, Glitter Boys,
and the explicitly identified toolchain and renderer dependencies.
Needed updates estimated at XS, S, or M must meet the
[software update policy](../docs/wiki/src/content/docs/how-to/track-a-version-pin-with-renovate.md#take-a-release-under-30-days-old). Each member needs
an exact release timestamp. Older snapshots without this evidence remain
readable but cannot authorize publication. A younger release needs a targeted
update outside the automated queue. Repository-root
`package.json` targets stay visible for manual upgrades because they select
monorepo-wide checks. The repo worker checks admission, and the isolated Codex
worker groups compatible candidates and prepares the upgrade. A credentialless
Job verifies the exact pins, changed paths, lockfiles, and affected checks.
A worker redeploy or missed heartbeat retries the interrupted step; a rejected
proposal or failed check does not. A proposal is retried once, and only with at
least 20 minutes left, because it repeats the model turn. A verification retry
observes the Job that is already running on its original image.
Before publishing, the repo worker checks admission again, applies the verified
patch to a fresh checkout, and checks the resulting commit against the
verification receipt.
Each GitHub write is journaled in `renovate-ranking/v1/dispatch.json`. The next
bundle can proceed after the exact head has a Woodpecker receipt. Open work
reserves its changed paths and lockfiles until it merges or closes. A native or
operator check the worker cannot complete is shown as a blocker in Hub.
The verifier image supplies the pinned Prisma schema engine for offline client
generation. Python verification downloads locked wheels before running builds
and tests offline. A dependency that requires an uncached source build stays
blocked.
.NET verification requires the SDK and a populated NuGet cache so MSBuild
runs offline.

For worker cutover, trigger `renovate-ranking-daily` on the active workers and
verify the resulting snapshot in Hub. Trigger `renovate-delta-enrichment` and
verify a release-note summary against its linked evidence. Unpause ranking and
enrichment after those Hub checks. To verify the isolated Codex worker can
prepare a proposal, start `runRenovateProposalCanary` on `monorepo-workflows`.
It reads the current ranked queue and returns the proposed pins, base, paths,
and patch digest. Pass `{"verify":true}` to run the proposal through the
native verifier and get a receipt tied to that patch and its checks. To check one
eligible update, include its `candidateId` from the latest Hub ranking. The
canary does not publish. The verifier prepares the checkout and dependency cache
before sealing network egress for the build and test phase. Start
`runRenovateBundleDispatch` on `monorepo-workflows` with
`{"preview":true}` to validate a bundle without publishing it. Check that
`temporal-renovate-publishing-enabled` resolves to `true` in the production
Flags deployment and the credentialless exact-head approval policy in the
deployed Woodpecker config extension before triggering the first live dispatch.
Verify the PR and exact Woodpecker head, then trigger again to confirm the first
head is unchanged. Unpause `renovate-bundle-dispatch` after those checks.
If publication needs to stop, pause `renovate-bundle-dispatch` and disable
`temporal-renovate-publishing-enabled` in production. The publishing flag also
allows pausing submissions while keeping the scheduled PR status readback active.

### Weekly LLM catalog refresh

`llm-catalog-refresh-weekly` runs the pricing refresh and model version scan
on Mondays. The scanner checks stable releases in the catalog's model lines and
stale references across tracked text outside `sandbox/archive/`. It runs on a
clean checkout of monorepo main and opens a draft PR with verified changes and
findings that need review. Remove `model-version-scan-review.json` from the
draft before marking it ready. The repo worker runs the in-repo scanner from
`packages/llm-models/scripts/model-version-scanner/cli.ts`.

Run both checks on demand with the production schedule command.

```bash
toolkit temporal --namespace prod schedule trigger --schedule-id llm-catalog-refresh-weekly
```

### Clone scratch space

`temporal-repo-worker` and `temporal-scout-worker` clone the monorepo into
`/tmp`. One clone plus its root install needs about 6.8 GiB, and the git backup
bundle needs more, so each worker mounts `/tmp` on its own 64 GiB `zfs-hdd`
claim instead of RAM or the NVMe pool. The claim outlives the pod: an init
container empties it before each start, which is safe only because these workers
use the `Recreate` strategy.

### Scheduled report PR remediation

`temporal-report-auto-remediation-enabled` (`src/config/report-remediation.ts`,
targeting key `temporal-remediation-<stage>`, default `true`) gates automated
Codex SDK and GitHub App pull-request follow-through across four scheduled
reports. Setting the flag to `false` returns `{ outcome: "skipped" }` without
cloning the repository or invoking the model; report delivery and alerting
continue unchanged.

The shared bot-PR runner (`src/activities/remediation/codex-pr-remediation.ts`)
executes on `repo-automation` (`temporal-repo-worker`) inside an isolated
`/tmp` clone. `temporal-repo-worker` stays non-root (UID/GID 1000, `fsGroup: 1000`,
`capabilities.drop: ["ALL"]`) so `/var/lib/git-backups/mirrors` ownership and
non-agent repo workloads are preserved, while opting its container into the
reviewed Talos Localhost Bubblewrap seccomp profile (`profiles/<selected>` from
`packages/homelab/src/talos/seccomp/promotion-policy.json`) so Codex Agent SDK's
`workspace-write` kernel sandbox runs with `scopedPermissions.denyReadPaths`
blocking `/tmp` outside its own checkout, `/run/secrets`, `/var/run/secrets`,
`/var/lib/git-backups`, `/etc/talos`, `/etc/kubernetes`, `/proc/1`, and `/proc/<workerPid>`. Only `OPENAI_API_KEY`
reaches the Codex subprocess (`gpt-6-luna`); GitHub App, Mail, S3, Alertmanager,
and Temporal credentials are stripped from its environment. Its temporary files
go to `node_modules/.tmp` in its checkout.

After the turn, every process that still uses the agent's checkout is ended.
Post-turn steps run outside the model and never in the agent's checkout. A check
checkout of the same commit installs the formatter first, then receives the
changes to allowed files (deletions included); formatting-only diffs are
discarded and domain verifiers drop unverified files there. A publish checkout
receives only the checked contents, compares paths and contents again before the
commit, and pushes. Changes outside the allowed files are left out and logged. A
change to an allowed file that cannot be carried over (a link, an unusual path, a
file mode change, a file above 16 MiB, or a deletion in the link job, which can
merge its own PR) stops the run with a non-retryable
`<prefix>Refused` failure that names the path. Verified diffs publish to a
content-addressed `chore/<slug>-<sha256_8>` branch so retries and subsequent
weekly runs reuse an open PR instead of creating duplicates. Remediation failures
are caught inside each Workflow so the underlying scan or summary report always
delivers.

- `link-rot-scan-weekly` (`remediateLinkRot`, `link-rot-remediation-v1` patch):
  edits only `.lycheeignore` (requiring a preceding `#` rationale comment and a
  host-anchored regex) and exact Markdown sources from `deadLinks`, re-runs
  `lychee`, and arms `autoMerge: true` only when zero dead links remain.
- `main-vuln-scan-weekly` (`remediateMainVulnerabilities`,
  `main-vuln-remediation-v1` patch): raises versions only in `package.json`
  files, `bun.lock`, and `packages/version-catalog/src/catalog.json` (never
  `.trivyignore`), proves `bun install --frozen-lockfile`, and opens a plain
  review PR (`autoMerge: false`) while keeping critical Alertmanager occurrences
  active until `main` scans clean. Builds and type checks of the proposal run
  only in the merge CI. Any other change refuses the proposal, and the report
  says why. Advisories in Cargo, Go, and Python files are only reported.
- `deps-summary-weekly` (`proposeMissingReleaseNoteOverrides`,
  `deps-summary-release-notes-pr-v1` patch): edits only `releaseNotesOverride`
  on missing entries in `packages/version-catalog/src/catalog.json`, verifies
  every added URL returns HTTP 200, opens a plain review PR (`autoMerge: false`),
  and feeds verified notes into the weekly synthesis.
- `scout-queue-windows-daily` (`refreshScoutQueueWindows`): when sparse-queue
  liveness confirms `ended` with a valid `endedOn` date (`start <= endedOn <= today`)
  and a reachable `https://` source returning HTTP 200, closes the open window
  in `queue-windows.json`, validates Scout's data schema tests, and opens or
  updates a plain review PR (`autoMerge: false`) on `chore/scout-queue-windows`.
  All PR-opening Scout report workflows (`scout-queue-windows`,
  `scout-data-dragon`, `scout-lane-priors`, and `scout-season-refresh`) attach
  `ReportRemediationV1` metadata whenever `prUrl` is present.

## Documentation

- [Temporal overview](../docs/wiki/src/content/docs/explanation/temporal/overview.md)
  explains the deployment and ownership model.
- [Workflow families](../docs/wiki/src/content/docs/explanation/temporal/workflow-families.md)
  explains domain boundaries.
- [Schedule reference](../docs/wiki/src/content/docs/reference/temporal-schedules.md)
  lists registered schedules and their policy.
- [Workflow reference](../docs/wiki/src/content/docs/reference/temporal-workflows.md)
  lists durable workflow interfaces.
- [Worker rollout how-to](../docs/wiki/src/content/docs/how-to/roll-out-a-temporal-worker-deployment.md)
  is the operator procedure.
- [Agent task boundary](../docs/wiki/src/content/docs/explanation/temporal/agent-task-boundary.md)
  and [input reference](../docs/wiki/src/content/docs/reference/agent-task-input.md)
  define generic agent tasks.

Source remains authoritative: schedule definitions live in
`src/schedules/schedule-definitions.ts`, role registries live beside worker
startup, and command schemas live in `scripts/`. [AGENTS.md](AGENTS.md) contains
only the constraints that every package task must keep in context.
