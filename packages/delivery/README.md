# Delivery

Delivery is the system of record for what has been built, what is selected to
run, where it runs, and what proved it ([model](docs/model.md)). It records
builds, artifacts and set revisions in PostgreSQL, admits deployments of
selections, and exposes one authenticated API used by its React UI, toolkit,
and Temporal workers. Woodpecker builds; Temporal executes deployments; target
adapters apply them. ArgoCD is the adapter for Kubernetes, and Delivery creates
every Application from its recipe body
([section 8](docs/model.md#8-position-on-argocd)). Git holds source and the
catalog. Delivery does not commit deployment state back to Git.

## Contributor commands

Run workspace dependency installation at the repository root. From this package:

```sh
bun run generate
bun run typecheck
bun run test
bun run lint
bun run build
bun run test:e2e
```

Tests start isolated disposable PostgreSQL clusters using the repository's
mise-managed `initdb` and `pg_ctl`. They require no production database or
credentials and do not skip database verification when binaries are missing.
`bun run migrate:deploy` applies committed Prisma migrations using `DATABASE_URL`.

The hosted API keeps its existing pod serving while one replacement runs
migrations and becomes ready. On shutdown the outgoing pod reports
`/readyz` unready and keeps serving until its EndpointSlice entry is no longer
ready while another is, then until no request has arrived for two seconds,
bounded at 25 seconds (`src/server/drain.ts`). Executors need this journal during the API's own
release. Schema migrations must therefore remain compatible with the serving
revision until its replacement passes readiness.

`/readyz` also runs `SELECT 1` through the API's own connection pool on every
probe, bounded at three seconds (`src/server/readiness.ts`), so a pool that
stops answering takes the pod out of the Service. `/healthz`, the liveness
probe, never touches the database, so a PostgreSQL outage does not restart the
API. Every wait on PostgreSQL is bounded (`src/infrastructure/database.ts`):
pool clients use TCP keepalive, acquisition waits at most Prisma's `maxWait`,
the server cancels statements and idle transactions that outlive the longest
transaction budget, and a query that gets no answer at all fails just after
that. The pool closes any client released while still in a transaction instead
of reusing it. The change-feed `LISTEN` connection sends a heartbeat query and
reconnects when the heartbeat gets no answer.

The API listens on port 7353 by default. `bun run dev` starts its watcher;
`bun run dev:client` runs Vite on port 7354 and proxies API requests to the
backend. The browser requires the same authenticated proxy as production.
The Playwright harness supplies a separate real proxy and disposable database
for local interaction tests (`e2e/server.ts` for the release specs and
`e2e/model-server.ts` for every `*model.spec.ts`), picking worktree-isolated free
ports automatically unless `DELIVERY_E2E_PORT` or `DELIVERY_MODEL_E2E_PORT` is
explicitly set. The model
harness reconciles its own catalog and records Arcade's releases, a
configuration rebind, monitor observations and a quarantined deploy through Delivery's own APIs (`e2e/model.ts`), plus a tofu stack waiting
at its approve step and archives for an operator-run stack and a channel
(`e2e/model-plan.ts`), so its pages read the real model routes. Each harness
names the images its ArgoCD double reports running (`liveImages`): Scout
production's accepted and retained worker builds in the release harness,
Arcade's accepted image in the model harness. It also names the run its
Woodpecker double reports for a pipeline number (`ciRuns`): four workflows by
default, every monorepo CI lane for Arcade's newest build in the model
harness, and that run in progress with a failed workflow for the release
harness's unqualified Streambot build (`e2e/pipeline-graph.ts`). Setting
`DELIVERY_HARNESS_MACHINE_CREDENTIALS` to a JSON array of disposable machine
credentials lets a client drive the admin and execute routes; the proxy then
passes their bearer tokens through. `src/testing/model-fixtures.ts` holds
contract-validated route responses for unit tests of the web app views and the
toolkit.

## Browser app

The React client is the Delivery web app, the homelab's CI/CD view. Every page has a URL, so links,
history, new tabs and bookmarks behave like any website. Routes are code-based
TanStack Router definitions in `src/client/router.tsx`:

| URL                            | Page                                                         |
| ------------------------------ | ------------------------------------------------------------ |
| `/` (home)                     | Overview: every active service, its environments, attention  |
| `/commits`                     | Commits by title and author, each with an "is it deployed?"  |
| `/commits/:sha`                | One commit: title, CI, every changed service by environment  |
| `/pipelines`                   | Every pipeline's newest execution, attention items, tools    |
| `/pipelines/:id`               | Promotion: source, build, test, version set, environments    |
| `/pipelines/:id/executions`    | Every build or composed version set and where it deployed    |
| `/builds/:id`, `/versions/:id` | One change end to end, with commit, CI run and artifacts     |
| `/deployments/:id`             | Steps, selection, approval, a tofu plan waiting for approval |
| `/environments/:id`            | Selection, monitor, rollback candidates, form                |
| `/recovery-intents/:id`        | One unified recovery intent and its inspection evidence      |
| `/deployments`, `/approvals`   | Deployment history; pending approvals and plans, recent ones |
| `/artifacts`, `/activity`      | Build qualification; the audit trail with catalog reconciles |

The overview reads `GET /api/v1/hub/grid` (`src/infrastructure/hub/grid.ts`):
every service whose lifecycle is `active` and that the server's catalog
declares, under its catalog group, including services only the v2 catalog
names. The page shows one panel per catalog kind; a group of several services
keeps its own heading, and a group of one is just that service. Each
environment carries the accepted set revision with the time its deployment
finished, and, only when the newest deployment is a different one, that
request's own revision beside its status (`r274 · 2 days ago`, then `r293
canceled`): one release's number never sits beside another's status. The
status is the newest deployment's (`not_started` when Delivery has recorded
none), with a deployment waiting on a saved-plan decision counted as awaiting
approval; the environment also carries whether that deployment requires
recovery and when a monitor alarm fired on the accepted release. That is
Delivery's deployment record, not runtime health: the route never asks ArgoCD,
and live state stays on the environment page's runtime panel. It issues nine
statements however many services it lists and traces no execution, because
every change event refetches it. Its attention items are the ones `GET /hub`
computes (`src/infrastructure/hub/attention.ts`), limited to active
environments: deployments and saved plans awaiting a decision, newest
deployments that failed, require recovery or have sat queued with no stage
started for `QUEUED_ATTENTION_MINUTES` (15), accepted releases a monitor alarm
fired on, and services whose newest build failed. Each item names what it is
about (`The deploy of r4 …`) instead of the executor's message. `?q=` and
`?status=` filter by service name and by an environment's status. At 600px
and narrower the tiles sit two to a row, and the services that need nobody
(every environment succeeded, or it has none, and no attention item names it)
fold behind a closed "Nothing needs attention" count; a catalog group folds
only when all of it is healthy and otherwise stays open.

The pipelines list shows each service's newest CI run (its result and the
Woodpecker run number, which every service that run built shares) apart from
its stages, where an environment locked by a failed deployment reads
"recovery required". Its status filter matches a pipeline with any stage in
that status.

A commit has one build per service, but only a build that produced a version
set (or a platform deployment) changed anything. `GET /api/v1/commits` and
`GET /api/v1/commits/:sha` (a full sha or an unambiguous prefix of at least
seven digits) answer "is it deployed?" from those rows alone. An environment
has the change when its accepted selection includes it: the same or a later
revision of the same lineage, or, across a component-list change that started
a new lineage, an automatic set whose order key (its main pipeline) is at or
past the change's. Otherwise the deployments that would deliver it, of its set
revision or a later one that includes it, decide: it is `deploying` only while
one is queued or running. With none in flight it names why: recovery required
(the environment's newest deployment locked it), awaiting approval, failed,
canceled, replaced (by a release that does not include it), waiting for the
environment it promotes from, not started (automatic) or needs a manual
release. A failed build is carried when a later main commit's build of the
same service passed: main is linear, so that commit includes this one and
shipped its change. A commit's place on main is its push pipeline, so a rerun
of an older commit never carries a newer failure. `carriedFailures` names the
carrying commit. A carried failure is not a CI failure of the commit; instead
the first later release of the service (the first later passing build that
composed a set or has a platform deployment, since a build a newer verified
one supersedes composes nothing) joins `changed`, marked `includedIn`, so the
commit is not deployed until that release is live. While no later release
exists the service reads not released; a service no environment tracks has
nowhere to be released, so its carried failure adds no row. When every build
of a commit failed, its pipeline failed as a whole and CI published few or
none of the services it changed. CI selects what to build against the last
whole successful pipeline, so the first later commit whose pipeline passed
built everything this one changed: that commit's releases of services this
commit has no build of join `changed`, marked `includedIn`; a build there
that built new artifacts but composed nothing, because a newer build already
stood for its service, is followed to that newer build's release. A pipeline that
publishes several builds of one service for a commit still changed it once:
the service counts once, by its newest set, and each environment reads the
least advanced of its builds' states. A
commit's verdict is the most urgent of its services, then of its builds:
recovery required, failed, needs approval, CI failed (with nothing carrying
it), CI running, deploying, waiting, deployed; its `blocker` names the
environment that verdict came from and `blockers` lists every environment
without the change, most urgent first. A waiting commit's label names what
it waits on (needs manual release, not started, waiting for an earlier
stage); "not released" is reserved for a change no release of any changed
service includes yet. The response also regroups the
same rows by environment name, `prod` first, so a commit that touches many
services still answers "is it in prod?" as one count with its stragglers
named. The pure rules live in `src/infrastructure/hub/commit-status.ts`.

Both responses carry the commit's `title` and `author`. Qualification already
reads each build's exact Woodpecker pipeline and proves it the main push of
the build's revision; every such read, whether that pipeline is running,
passed or failed, reports the commit message and pipeline author, and Delivery
keeps the first report per commit in `SourceCommit`
(`src/infrastructure/hub/source-commit.ts`). The title is the message's first line,
at most 200 characters. The author is Woodpecker's: the forge account behind
the push. Either is `null` when Delivery holds none: the commit predates
capture, no build of it has been checked yet, or Woodpecker reported it empty.
The list never asks GitHub, so it works with GitHub enrichment off.

The report that first records a commit also writes one `build.source_recorded`
audit row in the same transaction, for the build being qualified and in the
name of the principal and request that asked. That row is the change event an
open commit list or commit page refetches on, so a title appears as soon as
the first check of any of its builds commits, while that build is still
pending. Later reports of the same commit record and audit nothing.

`GET /api/v1/commits` returns 25 commits and a `nextCursor`; `?cursor=` reads
the next page and an invalid cursor is a 400. Commits are ordered by when
Delivery first heard of each (its oldest CI build), then by sha. That time
never moves while a pipeline keeps registering builds, so a page does not
reshuffle under a reader. The page's "Older" and "Newest" links carry the
cursor as a search parameter.

The promotion and change pages draw their stages as one graph
(`src/client/components/pipeline/`). Wide, the stages are columns that share
the width down to 10rem each, so seven stages fit a 1280px window and only a
longer pipeline scrolls sideways; the transitions run along the top and each
stage is as tall as its own actions. Narrow, the stages stack. A stage lists up
to five actions; a longer list collapses behind a count of its outcomes
("14 workflows passed", "12 passed · 1 failed · 1 running") and opens by itself
while an action failed, is running or awaits approval, with those first. A CI
workflow's second line names a failed step only when the workflow itself
failed: Woodpecker also reports a step as failed when it stops a service
container at the end of a workflow that passed. The rules are pure functions
in `pipeline-view-model.ts`. On the promotion page each environment stage
carries its `accepted` release, and a line under its heading says what it
runs, what its newest deployment did with another release, and whether a
newer release is ready for it and how it arrives ("Running r274 · r293
canceled · r322 ready · needs approval", or "up to date"); a release that
waits for a person links to the environment (`environment-standing.ts`).

Filters and pages are search parameters. Forms are native `<form>` elements.
The Service and Environment filters suggest the catalog the overview shows
and accept an id, a display name ("Scout for LoL") or an unambiguous part of
one; a submit writes the resolved id to the URL
(`src/client/routes/catalog-filter.ts`). A value the server would refuse, or
one that names several services, never reaches the API: the list shows why,
beside a "Clear filters" link. Every list page keeps one live result line, and
"Older" and "Newest" move focus to the top of the list. A route that fails to
load, or names nothing, renders inside the app's layout and takes focus; a
request the server refused offers a way out instead of "Try again".
Every confirmation asks in console-ui's modal `Dialog`: a `ConfirmButton` owns
its question and renders it only while it is open, so a page with forty confirm
buttons holds no dialog until one asks. "Keep as is" takes focus first, Escape
cancels, and the dialog returns focus to its button. While the confirmed
action is in flight the button is `aria-disabled` rather than disabled, because
a disabled element cannot hold focus; a focused button that leaves the page
hands its focus to the page heading, and an open question leaves with it. The
server returns `index.html` for every non-API path.

The environment page leads with its state, then the actions: a summary line
(the accepted revision, the approval policy and the deployment in flight),
a notice when a deployment holds the environment, release state and runtime,
the release form, selection and monitor, rollback candidates, retained
workers and recent deployments. The page refuses what the server would: it
derives the deployment in the way from the environment's owner and its
recent deployments (`model/environment-status.ts`, after
`requireIdleEnvironment`). An owner that ended recovery-required reads as
"Recovery required" and locks the page's requests; a queued, running or
awaiting-approval one reads as in flight, and a running OpenTofu deployment
whose saved plan waits reads as awaiting plan approval. While either holds,
the release form, rebind and every rollback are disabled with a reason that
links that deployment. Forms keep their input after a refusal, tie the
server's message to the field it concerns and never show its error code. Rollback candidates that restore one
selection with one verdict share a row that rolls back to the accepted or
newest of them and lists every deployment that accepted it; each button's
accessible name adds the release and deployment it restores. It lists the
five newest of those rows and the accepted one, and collapses the older ones.
It lists worker builds with a desired host and collapses retained artifacts
without one; builds whose rows would read the same and offer no action share
one counted row, and a table where no build can be retired has no retirement
column. The
rollback-candidate and worker routes stay unpaged, because the toolkit reads
the whole lists. A candidate shows its set revision as `r274` when the page
has loaded that set revision (the service's 50 newest version sets and the
environment's 20 newest deployments) and as a short id otherwise.

The browser reads and writes through tRPC at `/trpc`
(`src/server/browser/router.ts`), with TanStack Query keyed by tRPC's router
paths (`src/client/queries.ts`, `src/client/change-keys.ts`). Each procedure
calls the same handler as the REST route it mirrors, with the same
authentication, scopes, write pause and error codes (`error.data.deliveryCode`
carries `CONFLICT`, `BUSY`, `INVALID`, `PAUSED` and the rest), and a write
sends its REST twin's body unchanged as `body`.

The `events.changes` tRPC subscription streams committed changes over
Server-Sent Events (`GET /api/v1/events` stays for other readers). An `Audit`
insert trigger issues `pg_notify`, so an event is published only after its
transaction commits. The stream opens with `ready` once the server is
listening; the browser then refetches the visible queries each change can
affect. After a reconnect it refetches everything, because the stream does not
replay. A dropped connection reconnects on `EventSource`'s schedule; a refused
or ended stream subscribes again after 3 seconds. While the stream is down,
visible queries poll every 30 seconds. A stopping server finishes its drain,
then ends every open stream so its listener can close. It waits for each other
request whose client is still connected, but not for a handler whose client has
already gone.

The REST routes stay beside `/trpc` while first-party callers migrate in
three staged steps:

1. **Delivery-A2a (server tRPC surface):** exposes every remaining `/api/v1/*`
   REST route as a typed tRPC procedure on `AppRouter` (`src/server/browser/router.ts`
   composing modular domain sub-routers under `src/server/trpc/`), totaling 126
   procedures matching all 126 `/api/v1/*` endpoints 1-for-1:
   - Core, Hub & search: `identity`, `overview`, `hub.*`, `commits.*`, `service.*`,
     `trace.*`, `integration.*`, `deployments.list`, `approvals.list`, `activity.list`,
     `events.changes`
   - Builds, versions, artifacts, registrations, catalog & qualification:
     `builds.*`, `versions.*`, `artifacts.*`, `registrations.*`, `catalog.*`,
     `qualification.*`, `ownership.handoverContext`
   - Deployments, dispatch, monitors, drift & removals: `deployment.*` (request,
     detail, approve, approvePlan, cancel, retry, claim, handoff, successor,
     attest, renewLease, orphan, stage, finish, observeMonitor, recordDrift),
     `dispatch.*`, `environment.*`, `monitors.watching`, `drift.selfHealing`,
     `removals.list`
   - Workers, platform, recovery & specialized domains: `workers.*`,
     `workerRecovery.*`, `platform.*`, `platformRecovery.*`, `contentRecovery.*`,
     `recoveryIntent.*`, `forum.*`, `imageRefresh.*`
     Every procedure calls the exact same shared handler as its REST twin with
     identical authentication, scopes, write-pause checks (including existing-stage
     settlement on `deployment.stage`), 16 MiB body limits on plan/catalog writes,
     and `error.data.deliveryCode` mapping. Fixed operational endpoints (`/healthz`,
     `/readyz`, `/metrics`) and the mTLS image-refresh listener stay plain HTTP.
2. **Delivery-A2b (caller cutover):** migrates `toolkit deploy`, Hub search,
   Temporal activities/workers, Woodpecker CI lanes, and Helm publication scripts
   onto typed tRPC clients once the A2a server is live in `delivery/prod`.
3. **Delivery-A2c (metrics-gated REST deletion):** removes `/api/v1/*` REST
   routes only after `delivery_http_requests_total{route="/api/v1/..."}` stays
   at zero across a full release of every caller. `delivery_trpc_procedures_total{procedure,type,result}`
   additionally counts bounded per-procedure tRPC invocations and outcomes.
   Extension HTTP methods share the `_OTHER` method label.

Commit, CI and runtime panels read Woodpecker, GitHub and ArgoCD on request.
Finished pipelines and merged commits are cached in `IntegrationSnapshot`
permanently; running pipelines and unmerged commits are refreshed after a short
TTL; ArgoCD state is only memoized for seconds. A disabled, unconfigured or
failing integration degrades its own panel and still links to the tool.

The runtime panel compares each accepted image component with the images
ArgoCD reports running for the same repository. A worker pool keeps older
builds running beside the accepted one until each is retired, so a live image
is explained by the accepted artifact or by a `WorkerVersion` of the
environment with a desired host. The check passes when the accepted digest is
running and nothing else is unexplained, and it reports the retained count and
lists any unexpected image. An environment with no pool passes only when every
live image is the accepted artifact.

An environment's observed revision is written when a deployment finishes and is
not probed afterwards, so the page dates it by that deployment and gives it no
fresh or stale state. The runtime panel is the live read.

A notice is a warning when it asks for a decision or flags a risk, an error
for a failure, info for plain information and ok for a positive outcome; its
glyph and word say which.

The client shares the ops console look (`@shepherdjerred/console-ui`): a `ConsoleShell`
(`DeliveryShell`): a sticky sidebar with `AppSwitcher` over `CONSOLE_LINKS`,
grouped `Main` navigation, live feed status, viewer identity, and `ThemeRow`
(preference under the shared `ops-theme` key; a choice stored under the old
`delivery-theme` key moves over once) beside an inset content panel whose
document scrolls. Below `900px` the sidebar gives way to a sticky top bar,
with the waiting-approvals link, and a modal navigation drawer. Every page
opens with `PageHeader`, a thin adapter over console-ui's `HeaderBar`: the
`h1` (`#main-heading`, focused after navigation), a back link or breadcrumb as
its lead, route tabs (`NavTabs`) and actions, then a muted line below.
Below the header a page is full-bleed console-ui pieces divided by hairlines:
`Banner`s, `Section`s (side by side in `.ui-columns`), `ui-table`s, `State`
lines, and forms on `Field`, `Checkbox`, `Textarea` and the `ui-form-actions`
row with console-ui's `Button`; prose inside a section sits in
`.ui-section-body`. Page stylesheets under `src/client/styles/` use only
console-ui's `--ui-*` tokens (Delivery has no token layer of its own) and keep
all their rules in console-ui's `ui.app` cascade layer, so every shared piece
wins over them; the conformance allowlist is empty. Tables stack on a phone
(`data-stack`), and the overview tightens at `(width <= 600px)`, where healthy
services fold. The step timeline, the diff, the pipeline graph and the
environment matrix stay Delivery's own widgets on those tokens.

Pages share these components from `src/client/components/`:

| Component                          | Renders                                                                            |
| ---------------------------------- | ---------------------------------------------------------------------------------- |
| `Status`                           | A Delivery state as console-ui's `StatusGlyph`; `label` gives a page its own words |
| `Facts`                            | Labelled values as console-ui's `DescriptionList`, one `Fact` each                 |
| `Notice`                           | Page news as console-ui's `Banner`, with a tone, an id, a `name` and `actions`     |
| `ConfirmButton`                    | A button that asks first in console-ui's `Dialog`; focus returns to it             |
| `CopyableIdentifier`               | An identifier shown whole beside console-ui's `CopyButton`                         |
| `Elapsed`, `Deadline`, `ClockTime` | Delivery's wording over console-ui's `Duration`, `ExactTime` and `RelativeTime`    |
| `Identifier`                       | A UUID or digest in a short form, its full value in `title` and text               |
| `Revision`                         | A set revision as its r-number (`r274`); `revisionLabel` gives the text            |
| `Receipt`                          | An evidence summary or step message: prose, or a JSON receipt as facts             |

`GET /api/v1/deployments` returns each deployment with `versionSetRevision`,
the number of the set revision it deploys, read for the whole page in one
query. The environment page reads the same field on its recent deployments
through `EnvironmentPageDetailSchema`. `EnvironmentDetailSchema`, which the
toolkit parses, is unchanged.

The deployment page reads top-down as what happened at each step. An evidence
`summary` is either prose or a JSON object that is the producer's machine
receipt; the evidence contract is unchanged, and the browser reads the string
(`parseEvidenceSummary` in `src/client/evidence.ts`). A JSON object renders
through `Receipt`: its `adapter` as the item's label, scalar fields as facts
under humanised keys, a UUID, digest or long token through `Identifier`, a flat
object or short list inline, and any deeper value as formatted JSON in a closed
disclosure. Anything else is text, shown as written. A step message that is
JSON is read the same way.

An evidence id says what recorded it, and `src/shared/evidence/scope.ts` is the
one grammar the server writes and reads and the browser groups by:

| Id after `<deployment>/`                         | Recorded by                          |
| ------------------------------------------------ | ------------------------------------ |
| `stage/<key>/<entry>`                            | The step with that stage key         |
| `finish/<entry>`                                 | The executor, with the result        |
| `monitor/<sequence>/<entry>`, `monitor/alarms/…` | The monitor's observation and alarms |
| `drift/<entry>`                                  | A drift observation                  |
| `recovery/<intent>/<entry>`                      | An Argo lock-recovery settlement     |
| `worker-recovery/…`, `content-recovery/…`        | A worker or content recovery         |

The entry is an offset or a fingerprint and never contains a `/`, so a stage
key is everything before the last one and a sub-stage keyed `<key>/<name>`
keeps its own evidence. The "Steps" region lists each step with its status,
duration, operation id and the evidence that step recorded, folded while the
step succeeded and open while it failed or is running. The "Evidence" region
holds what no listed step recorded, under "Reported with the result",
"Monitor", "Drift", "Recovery", "Steps not listed" and "Other evidence"; an id
outside the grammar is still evidence and is shown in the last group. "Frozen
inputs" folds each part away and opens the frozen platform, control-plane and
worker-pool panels while the deployment awaits approval.

The activity page shows what the common actions recorded: a stage write's
stage and status, a request's environment, set revision and override reasons,
a decision's override, a publication's service and source, and a result. Each
known action reads in plain words (`src/client/routes/activity/activity-labels.ts`)
with its recorded code as the title; an unknown one is shown as recorded. Each
row shows its clock reading to the second beside its age, so rows a minute
apart still order by eye. `GET /api/v1/activity` names the service,
environment and set revision number of every deployment, build and version
set entry (`subject`, read with one query per kind for the whole page), and
takes `problems=only` (actions ending in a failure, refusal, lapse or alarm)
and `within=hour|day`; the page's "Show" and "Time range" filters are those
search parameters. Consecutive stage writes of one deployment by one actor
fold into one entry that lists each stage, and a run of one routine build
record (`build.source_recorded`, `build.verified`, `build.published`) by one
actor folds into one counted entry. Folding is presentational and per fetched
page: the route still pages by audit row, so a run that crosses a page
boundary reads as one entry on each page.

Every moment the app states uses console-ui's one format: a relative time
("3m ago") keeps its exact moment in its title, and an absolute time reads in
Pacific time on a 24-hour clock ("Nov 26, 14:02 PT"), to the minute or to the
second where nearby moments are ordered. Wherever a
person reads a release, it is its set revision number (`r274`); a set revision
the page has not loaded shows the short form of its id. A service or
environment is named as the overview names it, with its id as the title; the
environment page keeps the id as its heading and names it in the header lead.

## Public contracts

`@shepherdjerred/delivery/contract` exports browser-safe Zod schemas and domain
types. `@shepherdjerred/delivery/client` exports `createDeliveryClient` with
injected transport and credentials. Responses are validated before consumption.

### Contracts for the model

`@shepherdjerred/delivery/model-contract` (`src/shared/model/`) carries the
schemas for the Delivery model specification (`docs/model.md`). The record,
the routes, the executor, the web app and the toolkit read them; `contract` keeps
the shared build, artifact and evidence schemas. The web app and toolkit call the
model routes through `createDeliveryClient`, whose model methods
(`src/shared/model/routes-client.ts`) validate each request body before
sending and each response before use.

- Catalog (4.1): `CatalogDocumentSchema` types every recipe body of the
  ops-model document and checks that a recipe binds only components of its own
  service and runners the catalog declares (P3, A5) and that each target
  instance is named by one environment (T6). `catalogRevision` is the
  `sha256:` fingerprint over `canonicalJson` of the parsed document that a
  deployment freezes; `serviceLineage` is the hex sha256 of a service's sorted
  component names (S1, R5). The structure itself is the language-neutral
  `@shepherdjerred/ops-model/catalog-document.schema.json`, mirrored by
  `@shepherdjerred/ops-model/catalog-document-shape.ts` and refined by
  `@shepherdjerred/ops-model/catalog-document.ts`.
- Recipe (4.7, section 5): `RecipeDefinitionSchema` discriminates on `kind`:
  `kubernetes-application` (full Application body, `chartComponent`,
  `artifactParameters`, a `runner` component reference, ordered `steps` with
  `pointOfNoReturn`, optional `sharedLock`, and an `oracle` of probes, tests
  and monitor), `static-site`, `tofu` (plan, approve, apply steps under the
  `platform` lock), `channel`, `operator-run` and `compound`. An
  `operator-run` recipe wraps a `kubernetes-application` or `tofu` recipe, or
  stands on its own around a `host` target (`model/operator-run-contract.ts`):
  a `host:<name>` lock instance and the image components a by-hand upgrade
  moves, as for `cluster-nodes`. Its bindings (components, instances,
  runners) are in `model/recipe-bindings.ts`.
  `recipeFromPipeline` (`model/recipe-adapter.ts`) maps a v1 `PipelineDefinition`
  onto a recipe: runner digests become the `ci` service's `image:ci-base`
  reference, `site:` archives become `archive:`, fixed v1 blocks become
  steps, and Helm `parameters` are refused because they are configuration
  (P4).
- Monitor (4.19): `MonitorSchema` (image component, alarm matchers with an
  `environment` label, evidence thresholds, `automatic` or `hold` policy;
  queries may use only `$window`, `$version` and `$gitSha`),
  `MonitorObservationInputSchema`, `MonitorObservationSchema`,
  `WatchingMonitorSchema`, `MonitorStatusSchema`, and the pure
  `renderMonitorQuery` and `monitorOutcome` helpers.
- Selection (4.9, D9): `SelectionSchema` and `RollbackCandidatesSchema`.
- Route views (`model/route-contract.ts`): the environment's accepted
  selection beside its declared binding, `DeploymentV2Schema` with its frozen
  selection, previous accepted and restored deployments, the approval queue
  item, the recovery-intent and attestation requests, the catalog reconcile
  result and state, the record each catalog reconcile audits, service
  retirement. `MonitorStatusSchema` carries the declared monitor and the
  latest observation so evidence reads against its threshold. The selection
  view names the declared recipe's kind, and the web app's environment detail
  names the release kind: that of the declared recipe a release freezes. An
  `operator-run` recipe is requested as one.
  `releaseKindOf` reads the stored kind as admission does, so a v1 `manual`
  pipeline is a `deploy` although the selection view normalises it to
  `operator-run`.
- Application render: `renderApplication` (`model/application-render.ts`)
  is the one rendering of a `kubernetes-application` recipe into its ArgoCD
  Application for one environment's selection; the executor writes it.
- Deployment and approval (4.12, 4.13): `CreateDeploymentV2Schema` with
  `deploy`, `promote`, `rollback` (naming `selectionDeploymentId`), `rebind`,
  `retire-host`, `channel-publish` and `operator-run`, plus the `override`
  marker; `ApprovalStatusSchema` and `ApprovalV2Schema` with `override`.
- Recovery (4.15): `RecoveryIntentV2Schema`, one intent shape keyed by
  deployment and sequence, with a `kind` inferred from the deployment.
- Evidence: `EvidenceInputSchema` in `contract`, including the `monitor`,
  `alarm`, `test`, `drift` and `attestation` kinds the model adds.

The API is rooted at `/api/v1`. The
[Delivery model reference](../docs/wiki/src/content/docs/reference/delivery-model.md#routes)
gives each model route's scope and toolkit command.

| Operation                                                       | Route                                                                 |
| --------------------------------------------------------------- | --------------------------------------------------------------------- |
| Authenticated principal                                         | `GET /identity`                                                       |
| Environments, recent executions, eligible artifacts             | `GET /overview`                                                       |
| Immutable set revisions                                         | `GET /versions`, `GET /versions/:id`                                  |
| Latest qualified component artifact                             | `GET /artifacts/latest-qualified?serviceId=…&component=…&kind=…`      |
| Producer comparison base, pending or qualified                  | `GET /artifacts/latest-retainable?…&kind=…&beforePipeline=…`          |
| Which listed `delivery-artifacts` objects are unreferenced      | `POST /artifacts/retention` (read scope; changes nothing)             |
| Register pending CI publication                                 | `POST /builds`                                                        |
| Compose a manual set revision                                   | `POST /versions`                                                      |
| Reconcile or read the catalog                                   | `POST /catalog/reconcile`, `GET /catalog`                             |
| Register a definition outside the catalog                       | `POST /pipelines`, `POST /environments`                               |
| Request a deployment of any kind                                | `POST /deployments`                                                   |
| Execution, stages, approval, evidence, saved plan               | `GET /deployments/:id`                                                |
| Human approval, or an override decision                         | `POST /deployments/:id/approval`                                      |
| Human approval or rejection of a tofu recipe's exact saved plan | `POST /deployments/:id/plan-approval`                                 |
| Cancel or retry                                                 | `POST /deployments/:id/cancel`, `POST /deployments/:id/retry`         |
| Accepted selection and declared binding                         | `GET /environments/:id/selection`                                     |
| Rollback candidates with exclusion reasons                      | `GET /environments/:id/rollback-candidates`                           |
| Monitor state of the accepted deployment                        | `GET /environments/:id/monitor`                                       |
| Open or inspect a recovery intent                               | `POST /deployments/:id/recovery-intents`, `GET /recovery-intents/:id` |
| Settle an `argo` recovery intent by readback                    | `POST /recovery-intents/:id/settle`                                   |
| List pending recovery intents, oldest first                     | `GET /recovery-intents?status=pending`                                |
| Close a pending intent whose deployment ended without it        | `POST /recovery-intents/:id/abandon`                                  |
| Request native site/Forum recovery under the retained lock      | `POST /deployments/:id/content-recovery`                              |
| Inspect frozen content recovery and native receipts             | `GET /content-recovery/:id`                                           |
| Attest an operator-run stage                                    | `POST /deployments/:id/attestations`                                  |
| Retire a service                                                | `POST /services/:id/retire`                                           |
| Hub, service pipeline and paginated executions                  | `GET /hub`, `GET /services/:id/pipeline`, `…/executions`              |
| Every active service and its environments' deployment record    | `GET /hub/grid`                                                       |
| One change, traced from build or set revision                   | `GET /builds/:id`, `GET /versions/:id/trace`                          |
| Paginated commits, deployments, builds and audit activity       | `GET /commits`, `GET /deployments`, `GET /builds`, `GET /activity`    |
| One commit by full sha or unambiguous prefix                    | `GET /commits/:sha`                                                   |
| Environment detail and approval queue                           | `GET /environments/:id`, `GET /approvals`                             |
| Woodpecker, GitHub and ArgoCD enrichment                        | `GET /builds/:id/ci`, `…/source`, `GET /environments/:id/runtime`     |
| Committed change stream                                         | `GET /events`                                                         |

Execute-scoped workers use `/qualification/pending`, `/builds/:id/qualify`,
`/reconcile`, `/dispatch/pending`, `/dispatch/monitor`, `/dispatch/:id/submitted`,
`/monitors/watching`, `/deployments/:id/monitor/observations`,
and deployment `claim`, `stages`, `finish`, and `orphan` operations. Workflow IDs come from the shared
`deliveryWorkflowId` helper.

The independent control-plane stage appends immutable evidence for native Job
admission, its dispatch journal, replay, and final acceptance. Exact proof replays
reuse existing records, including older indexed receipts. Stage operation identity
and completed-stage immutability remain mandatory; other stages retain indexed
evidence identities. A Minecraft release does not append a backup or restored
copy. Scheduled Velero backups are the only backup.

TSMC promotes automatically from the sandbox. Its server sub-recipe leads with
a `players-offline` step, which holds the release until nobody is connected.
The recipe contract allows at most one such gate and places it before sync.

Streambot ships in the shared `media` Application, so `streambot/prod` leads
with a `stream-idle` step that holds every `media` release while a voice room
plays, between tracks included. Its `holdLimitMinutes` (180) bounds the hold:
after three hours the step succeeds anyway, because Streambot resumes
interrupted sessions at their position after a restart. Cancelling the held
deployment ends it at the gate's next check, before any sync. The recipe contract allows at most one
`stream-idle` gate, before sync.
The `streambot/prod` gate is staged off (`STREAM_GATED_ENVIRONMENTS` is empty) until the live Delivery server runs a contract that knows `stream-idle`.

The TSMC recipe's `minecraft-upgrade` step declares its `releaseMode`. A release
restarts the retained world PVC and requires the usual exact source, image,
reconciliation and runtime acceptance. Scheduled Velero backups are the only
backup. Omitted modes are `retained-volume-restart`. Historical rows may still
say `verified-restore`; that value parses and takes the same retained-volume
path. Unknown modes fail validation. An image rollback is the same restart and
does not restore an older world. The deployment page has no Minecraft panel:
every recovery intent of such a release, whatever its kind or recorded release
mode, appears in the generic "Recovery intents" list. Reconciliation failures use an ordinary `argo`
recovery intent, which requires the same recorded request, native operation
identity and settled external work before releasing ownership.

CI registration is pending until the backend verifies the exact Woodpecker
main-push pipeline reached success. Artifact selection cannot consume pending
or failed publications. Qualification and initial set revision composition commit
atomically; pipeline order prevents a late older build from becoming the newest
automatic selection. New sets retain unchanged components from their base.
The latest-qualified-artifact lookup reads the matching component and kind from
the newest coherent automatic set revision, ordered by its qualifying CI pipeline
number in the configured repository. Both the set's qualifying build and the
component's original build must be verified in that repository. It returns the
original artifact and source identity. Manual compositions and late outputs that
never entered an automatic set do not affect this read-only producer lookup;
a missing component in the newest set returns 404 without searching older sets.
Artifact requirements bind dependent components to exact digests; an incompatible
combination fails release qualification with a visible reason. Automatic selection
coalesces only queued, unapproved automatic requests. Cancellation, rejection or
a monitor alarm suppresses that revision until a new eligible revision or explicit
operator request. An environment that another one promotes from waits for its
accepted deployment's monitor before it takes a newer automatic release, and then
takes only the newest ([D3](docs/model.md#412-deployment)). `POST /reconcile`
lists it under `skipped` with the reason. An operator's request is not held.

OS package refreshes process image-owning services sequentially, using a
separate, single-active Delivery intent for each service. The source is an
independently verified main push whose ancestry on current `main` is proved.
A bound protected Job receives a
signed, frozen inventory only after Delivery verifies its native Job and Pod
identity. Delivery independently reads the Job result, checks registry digests
and OS scan coverage, then settles the intent and composes verified builds
atomically. Settlement compares the service's live, accepted, desired and
observed images and checks pending CI and in-flight or manual selections.
If those checks supersede a service, the Workflow reports it blocked and
continues with the remaining services. A newer unrelated main commit need not
invalidate the refresh; the per-service checks prevent an older result from
overwriting a changed selection.
Scans cover final new and retained first-party digests on `linux/amd64` and
record high/critical counts and whether an OS package database was detected.
The Job log contains the findings. An image without a detected OS database is
not represented as a clean OS scan. Findings are advisory; scan or registry
read failures prevent successful qualification. Scans do not cover other
architectures or third-party images.
The image refresh routes and their scopes are listed in the
[Delivery model reference](../docs/wiki/src/content/docs/reference/delivery-model.md#routes).

The refresh verifier is an optional, separately CI-qualified image component
of Delivery, Delivery control plane and BuildKit. Qualification records durable
reference-recomposition work; a reconciliation sweep also discovers an
already-qualified producer after a reference is declared. It waits while a
target has pending CI, an active or recovery-required deployment, or a manual
accepted selection. Once safe, the target's automatic selection includes the
qualified immutable reference. Its Helm render carries that reference as
`delivery.imageRefreshRunner`, selecting the matching trusted runner and
admission resources. Without the optional reference those resources remain
inactive. Source configuration alone does not prove qualification, rollout or
successful live refresh.

Producers compare against the latest-retainable lookup instead, so a pipeline
that starts before the previous one qualifies still retains that pipeline's
unchanged images and charts by reference (B2). It returns the component of the
newest pending or verified CI build in the configured repository whose pipeline
is above the order key of the current lineage's live set and below the
producer's `beforePipeline`, or else the live set's entry. A set the catalog
migration carried is a qualified base. Failed builds, builds that reach a
failed build through their pending references, and builds the live set
supersedes (R4) are never a base. Registration accepts a retained original
whose build is still pending only from an earlier main pipeline of the same
repository. Qualification keeps the retaining build pending until that build
verifies. A failed reference fails the retaining build with a reason naming the
artifact, and the next pipeline rebuilds. A platform source's root chart and
site references gate it the same way, including producers registered before it
in the same pipeline. Only a build that precedes the waiting build in the order
key (pipeline, then registration sequence) is awaited; any other pending
reference fails qualification, so no build waits on itself or on a later
build.

The image producer writes `delivery-image-digests` for every candidate it
built, pushed, verified and found changed by runtime fingerprint, and
`delivery-retained-image-artifacts` for every retainable original it kept:
images it did not build and candidates whose fingerprint equals the original.
Delivery requires both handoffs; a retained original is referenced by its
existing artifact id and never republished as a new build. The runtime
fingerprint excludes the `VERSION` and `GIT_SHA` build arguments, so a retained
image keeps the original build's `VERSION` and `GIT_SHA`. That `GIT_SHA` is the
artifact's `sourceRevision`, and the worker pool stamps
`TEMPORAL_WORKER_BUILD_ID` from the same value, never from the pipeline number.

The publisher's `--static-archives` option requires the sites aggregate and
Scout producer receipts, including exact agreement on Scout artifacts. CI always produces immutable archives; API
registration waits only for the catalog endpoint's bootstrap.

Scout's archive producer freezes an independent Delivery release state.
It uses this build's verified candidate image, or reads the latest qualified
Scout image artifact from PostgreSQL for frontend-only builds. Reused images
retain their original artifact, build, and source identities. The static producer
receives a dedicated CI credential with read and publish scopes. It uses the
read scope for backend selection; it has no
deployment, execution, administration, or production approval scope.

Import snapshots retain source pins or runtime observations with `verified:
false`. They never create eligible artifacts, accepted deployments, or desired
environment selections.

## Reviewed registrations

The registration catalog covers ordinary applications and specialized
releases; static sites have only [model recipes](registrations/v2).
[Ordinary definitions](registrations/ordinary) and
[specialized definitions](registrations/specialized) declare their artifact
components, execution adapter, verification and approval policy. The homelab's
`delivery-target-policy.ts` checks the complete Application inventory against
these release boundaries. Infrastructure remains subject to `release-root`'s
guarded orchestration.

The Delivery model's catalog (`packages/ops-model/catalog-document.json`)
replaces these definitions at the cutover window. Its recipe and
configuration revisions are the generated files under
[`registrations/v2`](registrations/v2), one directory per environment; the
homelab generator writes them from the Application constructors and its
agreement test keeps them equal. They take new revision ids, so the v1
definitions stay registered and readable.

Registration does not transfer ownership. The reviewed service catalog's
`deliveryDelegations` map controls the Argo Application ownership boundary.
The retired pin writer has no deployment or Git mutation implementation.
Ownership transfers only after the previous release automation is stopped.
Build-scoped image metadata remains complete so chart packaging retains its
verified dependencies. No selected release version is recorded in that map.

Scout's backend and frontend share one environment, version set, deployment,
target lock and acceptance result for each stage. Its `scoutSite` policy binds
the frontend archive to the exact backend image digest. The executor first
verifies the backend's runtime and worker rollout, then activates and verifies
that archive. Approval covers the complete frozen selection once, and a failed
site activation leaves the release unaccepted under the backend's recovery
ownership. Frontend-only builds retain the original qualified backend
artifact.

## Authentication and configuration

Environment variables are bootstrap and credentials: `DATABASE_URL`, `HOST`,
`PORT`, `PUBLIC_ORIGIN`, `ENVIRONMENT`, `WOODPECKER_URL`, `WOODPECKER_REPO_ID`,
`WOODPECKER_TOKEN`, `DELIVERY_MACHINE_CREDENTIALS`, `ARGOCD_SERVER_URL`,
`ARGOCD_RECOVERY_TOKEN`, and the optional read-only `DELIVERY_GH_TOKEN`.
`ARGOCD_RECOVERY_TOKEN` is a read-only ArgoCD credential for the web app's runtime
panel only; no settlement reader uses it. The API holds no R2 credential.

Recovery never reads ArgoCD through its server or with the executor's
credential. The API's independent reader runs as the
`delivery/delivery-forum-observer` ServiceAccount and reads
`applications.argoproj.io` through the Kubernetes API with a projected token
([section 8](docs/model.md#8-position-on-argocd)). Recovery therefore works
while ArgoCD is down or upgrading.

Delivery's ArgoCD account creates, updates, deletes and syncs the Applications
its recipes name. The operator-run data layers, `delivery-data` and
`temporal-data`, stay outside that grant. Human ArgoCD accounts are read-only
on Applications; sync is an operation only Delivery performs. The break-glass
path is
[Regain write access to ArgoCD](../docs/wiki/src/content/docs/how-to/regain-write-access-to-argocd.md).

`toolkit deploy handover-context --machine` is an admin-only read of the API's
baked source identity, each environment's binding in the catalog as last
reconciled into PostgreSQL together with that reconciled `catalogRevision`
(the handover refuses unless it is the reviewed revision its descriptor
names), fresh write-admission state, the environments whose
catalog lifecycle is `active` and so admit deployments, and uncapped PostgreSQL
ownership/request/recovery counts. It refuses before any catalog reconciliation
and after a definition was registered outside the catalog since then. The
bounded `packages/homelab/scripts/ci/delivery-handover.ts` operator command
consumes that state and the exact reviewed source proof, independently checks
the paused Woodpecker webhook and drained native pipelines, then transfers only
the registered Applications' ownership annotation and disables their
auto-sync. Each UID/resource-version CAS preserves the complete native source,
parameters, destination and unrelated metadata; external private receipts
record intent and readback. It resolves the `delivery` and `delivery-platform`
credentials from their reviewed activation item references and never falls
back to an operator admin token.

Static producers require their dedicated
`DELIVERY_ARCHIVE_PUBLISHER_ACCESS_KEY_ID` and
`DELIVERY_ARCHIVE_PUBLISHER_SECRET_ACCESS_KEY`; missing credentials fail before
starting an S3 operation. That identity can access only `delivery-artifacts`.
The executor uses distinct `DELIVERY_SITE_ACTIVATOR_ACCESS_KEY_ID` and
`DELIVERY_SITE_ACTIVATOR_SECRET_ACCESS_KEY` credentials to read archives and
mutate the reviewed website bucket allowlist. S3 write permission includes
deletion; immutable archive checks do not imply an append-only storage policy.
The allowlist lives in the homelab's `delivery-storage-policy.json` and is
checked against every `static-site` recipe.

Cache invalidation uses a dedicated Cloudflare user token with Cache Purge
permission on the recipes' exact zones. The existing encrypted
`cloudflare-tokens` OpenTofu stack owns issuance and its 1Password handoff.
The static-site executor holds both the storage and the cache credential.

Human requests require an allowlisted Tailscale login from the existing
operator's fixed `delivery/delivery-operator-ingress`. The pinned operator strips
inbound identity headers and supplies the authenticated login. For each human
request, the API verifies its exact socket peer against fresh Kubernetes reads:
the current Ingress UID, exact managed parent labels, ready nonterminating proxy
Pod IP, and its current StatefulSet controller UID, labels and selector in the
`tailscale` namespace. It repeats those observations before trusting the peer.
Unknown, stale, duplicate or reused IP identities fail closed. The API's
short-lived projected identity can only get that Ingress, list proxy-namespace
Pods and get their StatefulSets; no Secret access or workload writes are granted.
Kubernetes verification failure blocks human authentication with a useful
boundary error. There is no static IP, Pod CIDR or namespace-only trust fallback.
Browser mutations require the configured origin. Machine credentials carry
server-configured scopes; a publishing credential cannot deploy or execute,
and machine credentials cannot approve production releases. Bearer authentication
does not read Kubernetes or inherit proxy identity. Credential values are never
returned by the identity endpoint. Health checks also require no Kubernetes access.

Typed configuration resolves fresh flag snapshots for `delivery-writes-enabled`,
`delivery-operator-logins` and `delivery-enrichment-sources`. Admission and the
ownership handover read the catalog lifecycle. Defaults deny writes, authorize no human logins
and query no external integration. The enrichment flag is a JSON list drawn
from `woodpecker`, `github` and `argocd`. The GitHub token is the
`githubReader` 1Password item in the homelab Delivery activation, mounted as
`DELIVERY_GH_TOKEN`. It authenticates the web app's commit context and the independent
GitHub tag and tarball reads of source acquisition, which anonymously share the
egress IP's hourly quota with CI. It is currently CI's download token in
`ci-github-credentials`; a fine-grained public-read token replaces it.
Proxy trust is verified native ownership,
not a feature flag.
Pausing writes stops admission of new effects while allowing cancellation and
recording results of already owned operations. Environments whose approval
policy is `required` need a human approval bound to the frozen selection.

## Execution and recovery

Deployment requests, audit events, and outbox submissions commit together.
Idempotency keys bind the request to its authenticated actor and exact inputs.
Claiming work checks the environment's binding generation, records a lease and
acquires a durable lock on every target instance the recipe acts on, in
canonical order, plus at most one named shared lock. Different targets execute
independently. A global executor bound, held as typed configuration, limits
simultaneously owned deployments ([D10](docs/model.md#412-deployment)).

Admission evaluates every prerequisite edge of the environment, freezes each
prerequisite's accepted selection into the deployment, and rechecks on retry
([Z1](docs/model.md#418-prerequisite-edge)). Edges are the only declared
ordering between environments ([Z3](docs/model.md#418-prerequisite-edge)).

Rollback restores the named accepted deployment's set revision, recipe and
configuration. `GET /environments/:id/rollback-candidates` lists every
previously accepted selection, newest first and the accepted one included,
with the reason any is excluded: a lowered `forwardOnly` key, a crossed
`pointOfNoReturn` step, a `forwardOnly` channel, or a `delivery-artifacts`
archive past the rollback window
([D9](docs/model.md#412-deployment)). Admission refuses an excluded candidate
with that reason. Promotion requires the source's accepted deployment to be
`settled` or `unmonitored`, and retries recheck it. An approved promotion also
stays valid when the source has only moved forward since
([M2](docs/model.md#416-promotion-tree)). A running deployment's detail then names
that source acceptance as `promotedAcceptanceId`, and the worker preflight proves
it instead of the source's live routing. The executor declares this ability in the
`x-delivery-executor-capabilities` claim header; without it, a worker promotion
whose source moved on is refused as stale.

A deployment has one approval decision, made by a human and bound to its
frozen selection ([4.13](docs/model.md#413-approval)). A request in an
environment whose policy is `required` waits in `awaiting_approval`; the
approval expires if the binding generation moves first. A non-eligible
`deploy` needs an approval marked `override` (H4), decided with
`approve --override`. A `tofu` recipe with an approve step takes its one
decision at that step on the saved plan, through
`POST /deployments/:id/plan-approval` with the plan digest (H6). A rejection
discards the plan, and the approve step ends the deployment failed and releases
its locks. An override of such a deployment is cleared at selection, before the
plan runs. A monitor's automatic rollback carries a `restoration` approval
instead (H5).

Desired, observed, and accepted pointers are separate. Success requires the
exact selected revision plus reconciliation and acceptance evidence. Failed
deployments block automatic successors. Canceling running work is a request to
stop at a safe boundary, not an assertion that side effects were undone.

An ambiguous effect, an expired lease or an unsettled sub-step ends the
deployment `recovery-required`, keeping its result and its locks
([4.15](docs/model.md#415-recovery-intent)). Each dispatch tick opens an intent itself for a recovery-required
deployment that has no pending one, as the `delivery/auto-recovery` actor, and
settles a pending `argo` intent once the API's own readers prove every operation
finished or prove the guarded no-effect case below. Content targets are left
to an operator. A failed intent, opened automatically or by an operator, is
reopened as
`auto-<DEPLOYMENT_ID>-<N>` at least five minutes after the last intent
finished, up to five automatic intents per deployment, so a reader that met a
Kubernetes API restart tries again and a refusal that persists still
escalates (`src/infrastructure/execution/auto-recovery.ts`). A Kubernetes API
that does not answer a settlement reader is `UNAVAILABLE` (HTTP 503), which
callers retry; a refused or missing reader identity is `PAUSED`.
An administrator creates a
recovery intent with `POST /deployments/:id/recovery-intents`, supplying a
request ID, reason, expected generation and, for a compound recipe, the
sub-step. A deployment has at most one pending intent. Its `kind` follows the
deployment: `argo`, `worker`, `platform`, `content` or `minecraft`; a
`forum-baseline` intent comes from the Forum baseline inspection instead.

An `argo` intent settles through `POST /recovery-intents/:id/settle` (admin)
with the exact finished Argo operation UUID. The API reads the Application
object through its own reader and verifies the recorded request, the
environment ownership annotation, the finished operation and settled Jobs. A
compound recipe made only of Applications is read Application by
Application: each sub-recipe's recorded sync request must match its
Application, the supplied UUID may be any one of their operations, and each
Application records its own evidence; a sub-recipe whose sync was never
recorded keeps ownership. A sync stage that was recorded but whose request
never reached an operation (a pre-sync guard refused, AI-884) settles only when
the Application is quiescent, its last operation carries an earlier request and
finished before the sync stage started, and its `spec.source` is either the
last synced history entry or exactly this deployment's own apply-safety body
(its selected chart, or for a Git source the body the recipe renders over the
frozen selection: the archive's commit and every Kustomize image override at
its frozen digest); any other source keeps ownership.

The automatic reader also supports the declared first Artifacts release whose
sync never reached ArgoCD. It verifies the frozen chart, the exact Application
creation receipt, the absence of sync operations and history, and the chart's
resource scope. It directly checks for the absence of the `artifacts` Namespace
through the projected Kubernetes identity. That identity's Namespace grant
allows only `get` for that name.

The settlement transaction rechecks the intent's binding generation and
refuses an intent already settled. Every other kind uses its own reader.
Settlement records what it found and releases ownership without accepting the
failed deployment or moving the accepted selection. `POST /recovery-intents/:id/abandon`
(admin) closes a pending intent of any kind as `failed` when its deployment is
terminal and no longer recovery-required, also while writes are paused. It
releases nothing, and it refuses
an intent with an unrestored producer barrier or a dispatched recovery
Workflow. Intent creation and
settlement work while writes are paused and while Temporal or ArgoCD's API is
unavailable; no route releases a recovery-required deployment's lock without
an intent.

`toolkit deploy recover <DEPLOYMENT_ID> --expected-generation <N> --reason
<EXPLANATION> --machine` opens the intent; with `--operation-id
<ARGO_OPERATION_UUID>` it then settles an `argo` intent by that readback.
`toolkit deploy recovery <INTENT_ID>` inspects an intent and its evidence. The
operator procedure is in
[Cut a homelab release](../docs/wiki/src/content/docs/how-to/cut-a-homelab-release.md#recover-a-deployment-that-requires-recovery).
An active operation, mismatched identity, missing read credential or unsettled
Job keeps ownership locked. Do not remove database locks to bypass that check.

Settlement readers never use the ArgoCD server or an executor credential. The
API container projects a short-lived token of its own ServiceAccount,
`delivery-forum-observer`, into one directory per reader, and each reader's Role
grants only what it reads. Kubernetes projects only the pod's own account, so
every reader token carries that account's whole authority: these read-only
Roles, the operator-ingress observer and, with the Forum capability, the Forum
exec that admission fences to one readonly command. The directories separate
use, not authority, and a homelab test pins the account's complete grant set. A
missing projection pauses settlement and keeps ownership.

| Reader Role                        | Grant                                                                                                   |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `delivery-application-reader`      | get, list, watch Applications in `argocd`                                                               |
| `delivery-endpoint-reader`         | get, list, watch EndpointSlices in `delivery`, read while the API drains on shutdown                    |
| `delivery-worker-recovery-reader`  | get, list, watch Pods and Deployments in `temporal`, `scout-beta` and `scout-prod`                      |
| `delivery-forum-baseline-reader`   | get, list, watch Pods, claims, Deployments, ReplicaSets and Jobs in the Forum namespaces                |
| `delivery-minecraft-report-reader` | a `delivery-tsmc-controller`-audience token; the controller reviews it and allows only its report `get` |

Every projected read is bounded, so a reader never buffers an unbounded body.
One response is at most 1 MiB. A collection is therefore read in pages of
`limit` and `continue` (`listKubernetes`), which the API server serves from one
resource version, and is bounded by an object count instead: a namespace keeps
one Deployment per retained worker host, so a whole list outgrows any single
response. One stored Application cannot be paged or narrowed and carries the
whole frozen worker pool several times over, so the Application reader's bound
is 4 MiB, above the API server's 3 MiB ceiling for one object. A response over
its bound pauses settlement and keeps ownership; the API logs
`delivery_kubernetes_read_failed` with the reader, the read's path and the
size, and the `PAUSED` body names the read and its size.

`content` intents cover static sites, Scout frontends and Forum. Native
inspection and bounded repair retain the frozen artifacts and the original
backup. A failed inspection keeps ownership. A journaled producer host awaiting
restoration continues to block dispatch even after settlement succeeds. A
recovery intent never authorises a database rollback.

A model `tofu` recipe has no Application, so its recovery intent is a platform
recovery. The recovery Job runs with the runner its admission froze, from the
stack archive its selection froze (X8), and proves the plan Job and, once a
plan was saved, the apply Job. Recovery converges forward only: the stack must
equal that frozen source with zero proposed changes, directly or after an exact
recovery plan is approved by the stack's policy and applied. The saved plan's
state lineage bounds both.

Ordinary worker rollout admission requires a verified retained-host baseline.
Fixed-profile recipes support independent host-only baseline verification.
Forum upgrade admission requires a verified accepted baseline and its frozen
prior configuration. After an owned Forum sync succeeds, verification waits at
most five minutes for genuine Synced and Healthy status while rechecking the
exact release and active claim. Pending status never accepts a release or
repeats its migration.

An `operator-run` deployment records intent for each stage and then waits.
The operator performs the stage and posts attested evidence with
`POST /deployments/:id/attestations` (`toolkit deploy attest`); the stage
settles only on that evidence ([section 5](docs/model.md#5-target-kinds)).
The attestor is a distinct operator identity (X13): a machine credential with
the `attest` scope. The API refuses an attestation from any `execute`
credential or from an identity that has claimed, renewed or handed off the
deployment, and it refuses to start with a machine credential holding both
`attest` and `execute`. The attestor's token is the Delivery service item's
`DELIVERY_ATTEST_TOKEN` field, and its principal (`delivery-operator-attestor`,
scopes `read` and `attest`) is an entry of `DELIVERY_MACHINE_CREDENTIALS`.

A deployment of a self-hosted service (`delivery`, `delivery-control-plane`,
`temporal`, `argocd`) first acquires the global dispatch barrier: new claims
stop and queues drain before the effect ([D8](docs/model.md#412-deployment)).
The drain does not wait on a deployment parked at a gate that may wait
indefinitely and changes nothing meanwhile: a saved plan awaiting its human
decision, an operator-run awaiting attestation, or a `players-offline` or
`stream-idle` gate whose stage is its only running one. While the barrier is
held, such a plan's `step-apply` and such a gate's settlement answer `BUSY`,
so the gate keeps waiting and passes once the self-hosted release finishes.
A deployment is never owned by a different executor identity (D7). After
applying, its executor calls `POST /deployments/:id/handoff`, leaving it owned
with a handoff marker and a frozen lease. Its one successor Workflow,
`delivery/<id>/successor`, claims the marker through
`POST /deployments/:id/successor` before continuing. No other identity,
ordinary claim or lease renewal takes the marker, and the outgoing Workflow's
close is not an orphan. The successor verifies acceptance and finishes; if it
cannot, the deployment ends recovery-required with its locks and barrier held.

Between successive self-hosted releases, a clean completion gives one turn to
the oldest currently eligible ordinary deployment with a submitted Workflow.
A replacement request can take the turn once its Workflow is submitted. The
turn expires 90 seconds after the original completion if nobody claims it. A
deployment that claims runs under the normal custody rules. If no ordinary
deployment qualifies, the next self-hosted release can proceed as soon as its
normal drain and admission checks pass.

## Monitors

A recipe's oracle may declare a monitor: one image component, alarm matchers
that include an `environment` label, evidence queries with thresholds, and an
`automatic` or `hold` policy ([4.19](docs/model.md#419-monitor)). Queries may
use only `$window`, `$version`, `$gitSha` and `$acceptedAt`. The latter is the
deployment's acceptance time as an unquoted Unix timestamp in seconds, with
millisecond precision.

Acceptance starts the monitor: `watching` when the frozen recipe declares one,
otherwise `unmonitored`. The dispatch workflow lists `GET /monitors/watching`,
queries Prometheus for firing alerts and each evidence query, and posts the
result to `POST /deployments/:id/monitor/observations`. The API classifies the
observation in one transaction. Only an alarm in the monitor's set that became
active at or after the deployment's claim counts; an alarm already active is
recorded as pre-existing `alarm` evidence ([W2](docs/model.md#419-monitor)).

Every threshold met with no counted alarm settles the monitor and records
`monitor` evidence. A counted alarm records `alarm` evidence and suppresses the
alarmed set revision for automatic selection. Under `automatic` policy it also
queues a rollback to the latest earlier settled or unmonitored selection that
is an eligible rollback candidate. It carries that selection's approval as a
`restoration` approval ([H5](docs/model.md#413-approval)). With no such
candidate, or one never approved where policy requires approval, the
environment is held with the reason. Under `hold` policy the environment waits
for an operator. `promote` requires the source's accepted deployment to be
`settled` or `unmonitored` ([W3](docs/model.md#419-monitor)).

## OpenTofu stacks

Each stack is a service, `tofu-<stack>`, with one component,
`archive:tofu-<stack>`. CI freezes the stack directory, lock file and local
modules into that archive; `desired-state.json` is configuration, with
`forwardOnly` keys where a value must never decrease
([X8](docs/model.md#9-decisions)). The archive leaves it out, so each plan,
apply and recovery Job receives the frozen configuration's desired state in
its input. A `tofu` deployment runs plan, approval
where the environment's policy requires one, and apply as steps of one
deployment under the stack lock and the `platform` shared lock
([T1](docs/model.md#411-target)). Operator-only stacks are `operator-run`
environments.

Each apply freezes one successful unexpired plan. Plans bind the selected
archive digest, stack, native Job UID/specification, state lineage/serial,
and plaintext digest. AES-256-GCM envelopes use a dedicated key and
authenticated receipt metadata; plaintext is bounded to 8 MiB and plan lifetime
to 24 hours. The API stores only the encrypted plan and consumes it once.
Reviewed-plan stacks require a human decision on that exact apply; automatic
stacks do not gain an extra manual approval. The apply step rechecks native
state before consuming the saved plan. Execute-only plan endpoints supply the
encrypted bytes to the fixed apply Job; reader and UI responses expose only
metadata. Provider children receive no Delivery API or 1Password credential.

A `platform` recovery intent preserves a failed plan or apply while
independently settling its quarantine. Read-only inspection must prove the
original Workflow closed, every original and recovery Job settled, and an
exact frozen desired or genuinely accepted prior target. Missing Job receipts
or deleted resources alone never prove that an external write did not occur.
A failed Discord apply may instead settle the `original` target: inspection
authenticates its approved saved plan against fresh provider reads and a stable
state lineage and serial, and excuses only resources that plan forgets from
state. The deployment stays failed. A model recovery Job runs its harness from
the accepted `temporal-workers/prod` source revision, which the intent pins, and
the stack from the deployment's frozen archive. Partial recovery produces
a new immutable encrypted plan on the same intent, subject to the stack's
approval policy.

## Retained Workflow workers

Each environment owns a PostgreSQL `WorkerVersion` pool keyed by the exact
Temporal build ID (the original image source revision). A record retains its
original qualified artifact/build identities, image digest and runtime manifest
digests, introducing deployment, and a fixed reviewed host profile. Central hosts
serve `monorepo-workflows` in both `prod` and `beta`; Scout hosts serve their one
stage namespace and queue. Host profiles contain no arbitrary pod settings or
credentials. Worker records and artifacts are retained when their desired replica
count becomes zero.

Delivery's executor, platform worker, TSMC controller, and their capabilities
belong to the separate `delivery-control-plane` service and Application, with
the environment `delivery-control-plane/prod`. Its image is an original
qualified `image:temporal-worker` artifact owned by its producer and bound by
reference ([A5](docs/model.md#45-artifact)). Ordinary Temporal set revisions
contain only application and worker components. Rolling an application back
therefore cannot reconstruct older executor commands, probes, credentials, or
Pod templates. The control plane is a self-hosted service, so each of its
deployments runs under the global dispatch barrier described in
[Execution and recovery](#execution-and-recovery).

`GET /api/v1/environments/:id/workers` exposes the generation and retained pool
to authenticated readers. Admin-only `POST /api/v1/workers` adopts a qualified
original artifact selected by a verified accepted deployment or independently
verified host-only baseline. Adoption uses the
expected environment generation and is rejected while deployment inputs are
pending or owned.

A deployment freezes its complete worker pool with its selected candidate,
recipe, and configuration. Approval and duplicate request handling use that
same snapshot. Rollback restores the accepted candidate artifact and host
specification, recording the accepted deployment it restores. It also retains
newer live hosts; a historical zero never stops a currently live host. This
restores the exact target while safely retaining additional worker versions.

Deploy-scoped `POST /api/v1/workers/:id/retire` accepts only a request ID and the
expected environment/worker generations. It creates a normal identity-bound
`retire-host` deployment with one frozen zero-replica host and the accepted
routing candidate unchanged. That success does not suppress newer automatic
set revisions, because the retirement did not choose a version. Scout
production retirement requires human approval.
The intent changes no worker replica state and accepts no caller-supplied proof.

Delivery also retires drained hosts itself. Each dispatch tick, the executor
reads execute-scoped `GET /api/v1/workers/retirement-candidates`: idle
environments and their live, unreferenced hosts other than the accepted
candidate. For each environment it runs the read-only
retirement proof below and proposes the first host that passes through
`POST /api/v1/workers/:id/auto-retire`. Delivery then requests the same
`retire-host` deployment as `delivery/auto-retire`. In an environment whose
releases require approval, such as Scout production, that request waits in
`awaiting_approval` for a person, and no further host is proposed while it
waits. A newer eligible automatic worker release or promotion supersedes a
queued automated retirement, or one awaiting an undecided approval, before it
claims, so a pending proposal never holds releases back; a granted approval is
never superseded.
A failed or canceled retirement, automatic or operator-requested, suppresses
its host only while the environment still accepts the set revision it was
requested under; once a different set revision is accepted, the host is
offered again with fresh proof. Safety never rests on that suppression: every
offer and both claim fences re-prove the host.

The executor supplies fresh proof when claiming retirement and again immediately
before effects. Every served namespace/queue must exclude the retired build from
current and ramping routing and report zero exact open executions. The drainage
proof requires a check after the version's last deactivation.
An `inactive-unreferenced` proof covers an exact current `INACTIVE` incarnation
with its server creation time, no returned activation history, and repeated unchanged version,
routing, and zero-open observations. This proof invents no drainage timestamps;
idle pollers may remain until the guarded scale-to-zero operation. It does not
claim that an earlier deleted incarnation never ran.
Fresh routing and deactivation observations where applicable,
conflict tokens, and absence of candidate/canary/rollback references are required;
`DRAINED` alone is insufficient. PostgreSQL rechecks references, generations, and
the held environment/Application ownership on repeated claims. The same lock
covers selection, synchronization, and acceptance. Only successful acceptance
commits desired replicas zero; ambiguous failure retains ownership and the live
pool record. Historical artifacts remain available for a later approved rollback
that rehosts their exact original image. Deletion is a separate guarded prune.

Worker recovery uses a `worker` recovery intent, created through the shared
[recovery route](#execution-and-recovery) or
`POST /api/v1/deployments/:id/worker-recovery` with an exact environment
generation, request ID and inspection reason. The intent binds the frozen
deployment and current pool fingerprints. A scoped executor checks settled Argo
and Job identities, original hosts, and stable routing in every served
namespace. It reads the Application and the pool namespace's Deployments and
worker Pods only through `GET /api/v1/worker-recovery/:id/observation`, which
the API answers with its own readers, never the executor's ArgoCD token.
Completion accepts observations no older than sixty seconds and rechecks the
environment generation, both fingerprints and held Application lock in one
transaction. It records the evidence and releases quarantine while preserving
the original failed or canceled result, accepted release and worker replicas.
Generic Argo recovery cannot bypass this worker-specific proof. The dedicated
Workflow and the independent operator entrypoint use the same read-only
verifier; a healthy Delivery Workflow worker is not required for the
intent/completion API. Failed inspection retains quarantine. `toolkit deploy
workers recover` creates an intent; `workers recovery` inspects its state.

## Artifact origin and reuse

CI builds identify genuine first-party outputs. External artifacts additionally
record their original origin: upstream repository/name/version/checksum, or the
licensed bundle's manifest identity, XenForo version and original producer source.
An acquisition's first-party source revision identifies its verification checkout,
not the upstream chart's source. External builds have no invented CI URL. An
acquisition records the main pipeline that performed it (`repositoryId` and
`pipelineNumber`, its order key); rows acquired before that field keep NULLs.

Build source kinds are `ci` (the exact main-branch pipeline), `upstream` (an
acquisition verified against the upstream's published checksum), `attested`
(an operator-run producer whose evidence is recorded with the build) and the
older `licensed-bundle` rows that `attested` replaces. Every new build receives
`registrationSequence` from a global PostgreSQL sequence; it is the order key of
an attested build. Forum bundle publication creates an `attested` build whose
artifact keeps the `licensed-bundle` origin.

Bytes are the identity. Automatic composition compares every component's digest
with the base set revision; a build whose artifacts carry new ids but identical
digests composes nothing, and its rows stay unselected. Chart artifacts also
carry `contentFingerprint`, the producer's chart content hash with the version
string excluded, so CI can retain an unchanged chart instead of republishing it
under a new version.

Bytes in self-hosted stores (`s3://delivery-artifacts/`,
`s3://storm-forum-releases/`) are not copied elsewhere. Scheduled Velero
backups are the only backup; images and charts in external registries rely on
registry retention, an accepted risk.

Delivery decides which `delivery-artifacts` objects can be reclaimed (A6);
Temporal's `runDeliveryArtifactRetention` acts on the decision. An object stays
while any artifact row naming its URI is in:

- an environment's desired, observed or accepted set, or the last different set
  accepted before the current one;
- a set whose replacement was accepted within the rollback window;
- the target or restore set of a deployment that is unfinished or still holds
  something;
- the newest automatic set, or a build that can still compose one;
- a platform, worker or forum baseline reference.

It also stays for 14 days after it was written, registered, composed or
deployed. An unknown key, a contradictory registration, a referenced archive
missing from the listing, or an unreadable window makes nothing deletable.

The window is the `delivery-rollback-window-days` flag: 14 by default, 14 to 365.
Raising it does not restore archives already deleted: they become referenced but
missing, which blocks the pass until they age out or are rebuilt.

`requireRetainedArchives` refuses a rollback, deploy or composition whose
archive has no reason left to stay, whether or not it was deleted yet. Such a
version has to be built again from source. The Workflow waits a minute between
its inventory and its first recheck, longer than a request's transaction, so a
request that was still allowed is visible before anything is deleted.

`publishImmutableArchive` uploads a reused archive again once it is seven days
old, in a form that changes its ETag. The pass deletes with an ETag condition,
which SeaweedFS checks under its lock on the key, so a refresh and a delete
cannot lose the archive between them. The condition holds for `DeleteObject`
only; a `DeleteObjects` batch does not hold the lock.

A new kind of artifact reference must be added to
`src/infrastructure/artifact-retention/references.ts` in the same change.

Forum adoption preserves the original runtime's genuine CI/source identity and
the original licensed archive's digest and producer revision. When that immutable
revision predates the neutral dependency file, acquisition and original-baseline
inspection project only the licensed dependency fields from that revision's
`packages/storm-forum/config/forum.json`. A missing or invalid original manifest
blocks adoption. New release candidates always require the neutral policy at
their own original runtime revision.

An old runtime can be inspected without upgrading XenForo or installing the new
observer endpoint. The API's dedicated projected Kubernetes identity permits only
the fixed read-only PHP recipe in the canonical web container; CONNECT admission
rejects other commands, stdin and TTY. The inspector fences the real Application,
completed release Job, ready Pod owners/images, and both original bound PVCs before
and after observation. It repeats the same native proof immediately before the
first candidate selection. This establishes only a baseline pointer, never an
accepted application version. New observer-capable runtimes use the authenticated
HTTP reader. The API's observer token is not mounted into migration or Tailscale
containers, and its identity cannot read Secrets or create Pods.

Independent upstream acquisition is restricted to version-catalog entries that
declare `component: true` (`packages/version-catalog/src/catalog.json`), under
the component name the catalog document uses (`catalogComponentName`: a chart
by its name, an image by its repository basename, a GitHub source as
`archive:<repository>`), for a service the catalog
document declares as acquiring that component. The catalog is the one the
acquisition's own main revision commits to (B3), not the copy bundled into the
API image, which lags main: the API requires Woodpecker to report the named
pipeline as the exact main push of `sourceRevision`, then reads
`packages/version-catalog/src/catalog.json` at that commit from GitHub. So a
new component lands in one change with its acquiring service, and its main
pipeline acquires it from the API that pipeline is about to replace. Only a
catalog schema change needs an API that parses it to ship first. An
acquisition without a pipeline (a producer older than that field) is held to
the bundled catalog. An alias entry is pulled from
and verified at its `packageName` repository. A chart
entry is verified by bounded reads of the upstream index and archive against
the index checksum; an image entry, or a chart served from an OCI registry
(`datasource: docker`, such as Kueue's `oci://registry.k8s.io/kueue/charts/kueue`),
is verified by resolving its tag to the manifest digest through the registry
API and comparing it with the pinned digest, and an OCI chart's manifest must
carry Helm's chart config. Manifests are read from the catalog registry;
`registry.k8s.io` alone may redirect the read to its regional Artifact
Registry backing. A GitHub source entry pinned by tag (such as
`adyanth/cloudflare-operator`, which a Git-sourced Application syncs) is
acquired as the tarball of the commit the tag names. The acquiring pipeline
stores it content-addressed at
`s3://delivery-artifacts/sources/<owner>/<repo>/<sha256>.tar.gz` and registers it with
the commit as the artifact version and the tag in its origin. The server
resolves the tag to its commit on GitHub, requires that commit, and requires
the commit's tarball to hash to the digest, and a later acquisition of the
same original reuses it. A recipe whose Application has a Git source
binds that archive's version, an exact commit, as `targetRevision`, so ArgoCD
syncs only that commit. Its artifact parameters are Kustomize image overrides
only: `kustomize.images.<name>` binds an image component as a complete
reference, rendered as `kustomize.images` entries `<name>=<uri>@<digest>`, so
an upstream directory that leaves a placeholder image (cloudflare-operator's
`controller`) runs exactly the acquired digest. For charts and images, the artifact URI is the upstream location; nothing new is mirrored. The
Minecraft chart stays mirrored into ChartMuseum because the registered
`minecraft-tsmc` pipeline pulls it from there, and the server verifies mirror
bytes against the upstream checksum as well. Existing mirrored rows are never
rewritten. An immutable origin key per acquiring service makes concurrent acquisitions
by that service reuse one original artifact/build/source, while each service
the catalog names acquires its own; an unrelated acquiring CI failure does not
invalidate those independently verified bytes. `findQualifiedArtifact` returns
exact original metadata or a useful 404; omitting `version` matches bytes by
digest alone, which is how producers retain an unchanged archive.

A genuine CI publication may select `retainedArtifactIds`. PostgreSQL records
these references separately from artifact ownership, verifies qualification and
service/repository ownership, and never clones or relabels the original artifact.
Automatic composition remains tied to genuine main CI qualification. An external
acquisition alone creates no automatic version, and a publication retaining an
unchanged component selection creates no new version or redeployment. Manual
compositions remain separate from the automatic composition base.

## Operations

Woodpecker mirrors only the dedicated `delivery-ci-publisher` item (publisher token)
and `ci-build-handoff` item (handoff access/secret key pair), alongside its separate
artifact publication credentials. It never mirrors the broader Delivery service
or SeaweedFS administrative item. Rotation must update the issuer/API credential
registration and scoped publisher copy together, or the handoff IAM credential and
its scoped copy together; do not restore broad item projections.

The machine listener's `/metrics` endpoint exposes database-backed queue,
outbox, ownership, recovery and retained-worker gauges,
`delivery_http_requests_total{method,route,status}` (requests since start by
REST route pattern or tRPC procedure `/trpc/deployment.approve`), and
`delivery_trpc_procedures_total{procedure,type,result}` (tRPC invocations since
start by matched procedure path, `query`/`mutation`/`subscription` type, and
`ok`/`error` outcome). Labels use bounded operation enums, route patterns,
static procedure names, and catalog environment and service IDs; deployment,
artifact and request IDs and actors are not metric labels.
The activated homelab service includes a matching ServiceMonitor and the
[Delivery alerts](../homelab/src/cdk8s/src/resources/delivery/monitoring.ts).

| Metric                                                                                                         | Alert                            | Fires when                                                                                                                      |
| -------------------------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `up`                                                                                                           | `DeliveryUnavailable`            | the endpoint is not scraped for 5 minutes                                                                                       |
| `delivery_outbox_oldest_seconds`                                                                               | `DeliveryDispatchDelayed`        | a submission awaits Temporal acknowledgement over 10 minutes                                                                    |
| `delivery_recovery_required_deployments{environment,service_id,self_hosted}`                                   | `DeliveryRecoveryRequired`       | a recovery-required deployment holds the dispatch barrier for 5 minutes, one alert per target                                   |
| `delivery_queued_oldest_seconds{environment}`                                                                  | `DeliveryQueueStalled`           | an environment has waited over 3 hours to dispatch, for 10 minutes                                                              |
| `delivery_independent_recoveries_pending`                                                                      | `DeliveryRecoveryIntentsPending` | a recovery intent or journaled producer restoration stays pending for 1 hour                                                    |
| `delivery_platform_lock_held_seconds{environment,service_id,holder_status,recovery_required,producer_barrier}` | `DeliveryPlatformLockStranded`   | a holder that is not running, not recovery-required and holds no content producer barrier keeps the platform lock for 5 minutes |
| `delivery_stale_ownership_released_total{kind}`                                                                | `DeliveryStaleOwnershipReleased` | the dispatch sweep released a lock or active pointer from a settled deployment in the last hour                                 |

`delivery_queued_oldest_seconds` counts from the oldest queued request's outbox
entry, and keeps counting through supersession: a queued automatic request a
newer set revision canceled still counts until the environment's next claim.
`delivery_deployments_superseded_total{environment}` counts those cancellations.
Three hours exceeds the longest bounded holder of the barrier, the control
plane's 150-minute activity, so ordinary serialization never reaches it.
`delivery_platform_lock_held_seconds` is absent while the platform lock is
free. A terminal deployment that is not recovery-required holds nothing
([D11](docs/model.md#412-deployment)): finish, cancellation, rejection, orphan
recovery and every independent recovery settlement release its target locks,
the platform lock and the environment's active pointer in one transaction.
Content recovery alone keeps the platform lock as the journaled producer
barrier until the producer's restoration releases it. Each dispatch tick
(`POST /api/v1/reconcile`) also releases any such ownership a settled
deployment still holds, records a `deployment.stale_ownership_released` audit
row per released row, and counts it in
`delivery_stale_ownership_released_total{kind}` (`target_lock`,
`platform_lock`, `active_deployment`). It never touches a running or
recovery-required deployment. A release means some transition, or a manual
database change, settled a deployment without releasing it. The response is
[Respond to a stalled Delivery dispatch](../docs/wiki/src/content/docs/how-to/cut-a-homelab-release.md#respond-to-a-stalled-delivery-dispatch).

The API traces every request to Tempo as service `delivery` through the shared
[console tracing](../console-server/README.md#tracing): a server span named by
method and route pattern, and one `trpc.<procedure>` child per procedure call.
Spans carry the method, path (with its record IDs), status and an error's class
or code; never a query string, header, credential, body or error message. A
slow or missing collector never delays a request, and holds shutdown for at
most two seconds.

PostgreSQL is the permanent record and audit source; Temporal owns durable
execution. Scheduled Velero backups of the database volumes are the only
backup of the record; there is no separate snapshot, replica or restore tool.
Changes to the Delivery and Temporal PostgreSQL clusters are `operator-run`
deployments of `delivery-data` and `temporal-data`, never part of an image or
chart deployment.
