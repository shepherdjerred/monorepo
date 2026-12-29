# Hub (`alert-dashboard`)

`@shepherdjerred/alert-dashboard` is **Hub**, the homelab's web app for
personal tools, composed of [modules](#modules). Its built-in `core` module is
the ops overview and the durable, read-only alert ledger.

Hub is the product name only. The package, namespace, Service, PVC, Flags
namespace, image, metrics, 1Password item, Argo CD Application, and webhook URL
all stay `alert-dashboard`, so the ledger history is kept. The app is served on
the `hub`, `ops`, and `alerts` tailnet hosts. The wiki's
[Why Hub is one app built from modules](../docs/wiki/src/content/docs/explanation/homelab/hub.md)
explains the naming, the module model, and why Delivery stays a separate app.

With the Support count credential configured, Home shows linked Support queue
counts to verified operators. Hub reads the aggregates on demand. Case
content stays in Support.

The core module has two halves in one process:

- **Ops overview.** The Temporal `ops-snapshot` workflow posts an
  [`@shepherdjerred/ops-model`](../ops-model/README.md) snapshot, change events,
  and optional typed `OpsFacets` every five minutes. The dashboard stores
  snapshots and changes in PostgreSQL, upserts each facet key as a latest-only
  `OpsFacet` row cached in memory, applies the freshness policy at read time (a
  stale snapshot is never green), and renders Home (`/`), Services
  (`/services`), Cluster (`/cluster`), Flow (`/flow`), Monorepo (`/monorepo`),
  Code review (`/code-review`), Renovate (`/renovate`), Product (`/product`), The Storm (`/the-storm`), AI
  (`/ai`), Maintenance (`/maintenance`), Review (`/review`), and Reports
  (`/reports`) pages plus the daily and weekly digest email. Home is the one
  overview page. Its header bar holds the "Needs attention" filter as view
  tabs (All / Waiting on you, each with its count) and the snapshot's age.
  Below it, in order: the overall verdict; a strip of headline figures for
  firing alerts, what waits on Jerred, and Tracker triage; the Areas table
  (status as a glyph and word, issues against the busiest area, informational
  and waiting counts, and key metrics as chips); "Needs attention" as a signal
  table; a compact "New since last visit" table with "Mark all seen"; and a
  launcher of the other apps and the tools. "Needs attention" lists every
  signal at attention severity or waiting on Jerred, with an unread dot on
  each new one, and the filter narrows it to what waits on him
  (`/?show=waiting`, where the "Waiting on you" figure links). "New since last
  visit" stays because it also lists new informational signals that are not
  in "Needs attention". `/overview` was a separate page and
  now redirects to `/`, keeping its query string. Flow (pull requests and
  Tracker work) and Maintenance are section pages
  (`src/client/ops/section-page.tsx`): a summary card per snapshot section with
  every metric, then the trend charts, then a signal list per section. Flow was
  served at `/delivery`, the name of a different app; that URL redirects to
  `/flow` with its query string and fragment. A metric at warning, error, or
  unknown colours its figure and adds a severity glyph with its word. The AI page
  (`src/client/ops/ai-page.tsx`) shows its status with the section summary that
  explains it, API spend against the monthly budget beside the section's other
  metrics, then one table of subscription quota windows grouped by provider
  beside a table of usage by tool. Quota severity comes from the snapshot: a row
  takes its signal's severity and the page never derives one from the usage
  ratio, so a short window the collector reports as informational because it is
  about to reset stays informational. A window whose reset time is at or before
  the snapshot shows its last reading as "reset · was N%". Usage by tool is
  API-equivalent spend: what each tool's usage on the Mac this month would have
  cost at API prices. Most of it runs on subscriptions, so it compares the tools
  and is not a bill. Trend charts read Prometheus through named presets only;
  the browser never sends PromQL. A chart's legend shows each series' newest
  sample until a point is hovered. Every signal list renders through
  `SignalList` (`src/client/ops/signal-list.tsx`) as one table: it collapses
  same-kind signals with ops-model's `groupSignals` (an allowlist of kinds, so
  alerts never collapse) into a row whose title is a disclosure button,
  shows a capped number of entries (ten unless the list sets its own) under
  one heading row per severity ("Error 3"), and expands in place. Columns are
  the signal, where it belongs (the area on Home, the service elsewhere), its
  usage meter for quota windows, and how long it has lasted; below 640px of
  content width the middle columns fold into the signal's cell. There is no
  uncapped mode; the digest email groups the same way before its own row cap.
  Change timelines (`ChangeTimeline`) are a when / kind / change table that
  caps the same way, at fifteen. `e2e/volume.spec.ts` bounds page height at
  production volume, how far down Home its Areas table starts, and how far
  down the section pages their charts start.
- **Alert ledger & House chores.** Alertmanager remains authoritative for
  evaluation, grouping, inhibition, routing, and silences; this service stores
  actionable occurrence history (excluding `Watchdog`, `InfoInhibitor`,
  `severity=info`, and `null`-only receivers at ingest), serves the Ops Active
  (`/alerts`), House (`/house`), History (`/history` with `Ops`/`House`/`All`
  scope links), and System (`/system`) pages, sends grouped opening email
  through `@shepherdjerred/mail`, pushes eligible non-`pet-care` `category=household` chores and
  dismissals durably to Home Assistant (`HomeAssistantOutbox`) when
  `HOMEASSISTANT_URL` and `HOMEASSISTANT_TOKEN` are configured, and renders
  bounded Grafana-backed Prometheus, Loki, and Tempo previews for firing alerts.
  Firing Temporal workflow-task failure and nondeterminism alerts also produce
  fixed-message aggregate events in the Temporal Errors project. Forwarding is
  bounded and best effort: repeat notifications reuse the same event ID, but a
  crash or transport outage can lose an event if no later notification arrives.
  On `/alerts` (`src/client/dashboard-page.tsx`), any retained `Watchdog`
  occurrences are hidden by default behind a URL-synced `Show Watchdog` /
  `Hide Watchdog` toggle (`?watchdog=1`, forced visible when `severity=unknown`
  or search matches `"watchdog"`), and `AlertTable` (`src/client/alert-table.tsx`)
  is one table under a heading row per severity ("Critical 1"); it collapses
  `alertname`s with two or more occurrences into a row whose name is a
  disclosure button (highest severity, occurrence count, newest `openedAt`
  age) with each occurrence as a row under it, and leaves single occurrences
  inline. The ledger pages share one frame (`ScopedAlertPage`): a header bar
  with the reconciliation age and Refresh, a figure strip of the counts, a
  toolbar of search and filters, and the table, flush with the panel; at
  phone width each table row becomes a card of labelled values. History is
  an events table, System a components table with each state as a glyph and
  word, and an alert's detail page shows its metadata, lifecycle and webhook
  evidence as tables. Alert openings and
  resolutions also appear on the ops change timeline, derived from the ledger at
  read time, while daily and weekly Ops incident statistics exclude
  `category=household` chores.
- **Reports & outbound mail ledger (`/reports`).** Temporal report delivery and
  local backfill post `ReportRunIngestBatch` payloads (`ReportEnvelopeV1`,
  rendered HTML/plain-text mail, semantic `@sjer.red` sender/recipient, and
  Mail delivery or quiet-skip metadata) to `POST /internal/v1/reports/runs`,
  stored idempotently in the PostgreSQL `ReportRun` table and broadcast over the
  SSE `changes` bus (`reason: "reports"`). Completed daily and weekly `DigestRun`
  rows archive their `DigestReport` JSON, rendered HTML/plain-text bodies,
  subject, severity, signal counts, and `skipReason`. `/reports`
  (`src/client/reports/reports-page.tsx`) combines five headline KPIs, the
  14-stream recurring schedule matrix (12 Temporal scheduled reports + daily and
  weekly Ops digests with 30-day Pacific activity strips, freshness budgets, and
  PR badges), and a unified filterable feed across scheduled reports, digests,
  agent tasks, and incident outbox mail. Deep-dive inspectors at
  `/reports/runs/:id`, `/reports/digests/:kind/:periodKey` (serving a live
  preview for the active period before its scheduled send), and
  `/reports/mail/:id` expose remediation pull requests, finding state filters,
  all passed and failed checks, raw evidence commands and excerpts, sibling run
  history, linked `/alerts/:id` occurrences, and a sandboxed HTML/plain-text
  email preview.

### Facet-backed explorer routes & Visuals Kit

Beyond the snapshot section pages, Hub serves dedicated deep-dive explorers
backed by latest-only `OpsFacets` (`@shepherdjerred/ops-model/facets.ts`) and
shared visual primitives:

| Route          | Client entry                                | Facets & data                                                                                                                                                                                                                                                           |
| -------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/cluster`     | `src/client/ops/pages/cluster-page.tsx`     | `cluster` facet + Prometheus presets across URL-synced `?tab=` views (`nodes`, `workloads` with `?retained=1` pool toggle and degraded-first sort, `databases`, and `storage` for ZFS pools, NVMe, SeaweedFS)                                                           |
| `/monorepo`    | `src/client/ops/pages/monorepo-page.tsx`    | `monorepo` facet + CI/Turborepo presets: 7d remote cache hit ratio and saved hours, audit strip, PR code-review pool summary linking to `/code-review`, expensive/cache-missing tasks, and filterable workspace package directory                                       |
| `/code-review` | `src/client/ops/pages/code-review-page.tsx` | `monorepo` facet `codeReview` + `pr-code-review-*` presets: pool health and coordinator figures, 7d gate-outcome breakdown, range-aware assignment/outcome charts, and expandable per-provider weight, share, attempt-outcome, and cooldown detail                      |
| `/services/ci` | CI service view                             | Woodpecker queue counts, Kueue admission counts, monorepo workflows and recent runs, and finish estimates for running workflows and required PR CI                                                                                                                      |
| `/renovate`    | `src/client/ops/pages/renovate-page.tsx`    | `renovate` facet + velocity presets: updates that upgrade together as one row, vulnerability fixes first, with state, bake or PR, and effort; `?expand=` opens one, `?tab=merged` recent merges. `alert-dashboard-renovate-grouping-enabled` off restores the old table |
| `/product`     | `src/client/ops/pages/product-page.tsx`     | `product` snapshot section + `analytics` facet: 24h/7d traffic KPIs, conversion funnels with step retention, site traffic & Core Web Vitals (`p75` LCP/INP, exceptions, rageclicks), and top pages/referrers                                                            |
| `/the-storm`   | `src/client/ops/pages/the-storm-page.tsx`   | `minecraft`, `storm-brain`, and `storm-forum` service health, `ts-mc.net` slice of the `analytics` facet, player, Storm Brain, and `target="minecraft"` namespace presets, filtered signals/changes, `/promotion` link                                                  |
| `/reports`     | `src/client/reports/reports-page.tsx`       | `ReportRun` + archived `DigestRun` + incident `EmailOutbox` ledger: 14-stream 30d Pacific schedule matrix, URL-synced unified feed, and `/reports/{runs/:id,digests/:kind/:periodKey,mail/:id}` inspectors                                                              |

These pages share the **Visuals Kit** (`src/client/visuals/`), drawn on the
shared console look:

- `DataTable` (`data-table.tsx`): accessible sortable/searchable table with
  filters, initial row caps, expandable detail rows (`renderExpanded`), and
  client-side CSV/JSON export (`formatDataTableCsv`, `formatDataTableJson`).
  The table is console-ui's `ui-table` (30px head row, 36px rows, hairlines,
  mono right-aligned numerals); its toolbar uses console-ui's `Tabs` for
  filters and `Button` for export. A table of more than three columns turns
  each row into a labelled card below 680px of its own width; one of up to
  three columns stays a table and wraps its cells. The caption is the
  table's title bar in both layouts.
- `BudgetMeter` and `StackedMeter` (`meters.tsx`): capacity/endurance gauges and
  proportional segment bars. A meter's severity is its `data-sev`; a meter that
  needs attention also shows the severity's glyph and word.
- `Sparkline` (`sparkline.tsx`), `StatusMatrix` (`status-matrix.tsx`), and
  `StackTree` / `buildStackForest` (`stack-tree.tsx`) for inline 7d trends,
  multi-environment check grids, and stacked PR trees. The matrix and the
  stack tree are `ui-table`s: a stacked PR is a row indented under the PR it
  builds on, with its checks, review and conflict state as glyphs and words.
  Matrix cells and sparklines take their colour from `data-sev`; matrix cells
  always pair a glyph with their word.
- `.visual-pill` with `pillSeverity` (`pill.ts`): a category chip, or, with a
  severity, a chip whose glyph takes that severity's colour.
- Multi-mode `UplotChart` (`src/client/charts/uplot-chart.tsx`) and
  `SeriesChart` (`src/client/charts/series-chart.tsx`): supports `"line"`,
  `"stacked-area"`, and `"bar"` modes, horizontal `ChartThreshold` overlays,
  crosshair synchronization across sibling charts via `syncKey`
  (`getChartSync`), live resting legends, and collapsible data tables.

Every table in Hub is a console-ui `ui-table`; Hub has no plain-table
defaults of its own. The AI page's quota, tool-spend and Review's comparison
tables are hand-built `ui-table`s; quota rows carry `data-sev` (and `data-reset` after a window
resets) and use console-ui's 64px inline meter. Hub's table, meter and chart
chrome lives in `src/styles/tables.css`, `src/styles/visuals.css` and the
chart section of `src/styles/globals.css`.

It is deployed: CI builds and pushes the image (the `alert-dashboard` target in
[`ci/scripts/images/image-targets.ts`](../../ci/scripts/images/image-targets.ts)),
the digest is pinned in
[`packages/homelab/src/cdk8s/src/versions.ts`](../homelab/src/cdk8s/src/versions.ts),
and an ArgoCD `Application`
([`argo-applications/observability/alert-dashboard.ts`](../homelab/src/cdk8s/src/resources/argo-applications/observability/alert-dashboard.ts))
manages the workload.

## Local development

### The Storm promotion progress

Hub includes `/promotion`, inside the shell under "The Storm" in the sidebar.
Its server forwards the read-only promotion API to the worker's internal
status Service, authenticated with `OPS_INGEST_TOKEN`; browser clients never
receive that credential.
`PROMOTION_STATUS_URL` is an optional bootstrap service-address override.
Production reads shared worker history; the standalone local launcher below
reads the local SQLite ledger instead.

On the hosted page, Reddit outreach shows the schedule, publishing and account
state, today's Pacific totals, and the 12 most recent production sweeps from
today and yesterday. Expand a sweep to see its decision counts and verified
Reddit receipts. A later verification updates the original sweep. Open reply
attempts and remaining daily reply slots come from the reply ledger.

From the repository root, run:

```bash
bun packages/temporal/scripts/promotion/dashboard.ts
```

Open `http://127.0.0.1:7342/promotion` on the Mac running the command. This
local entry (`src/client/promotion/standalone.tsx`) renders the same page
content in one console panel under a minimal bar of its own (the brand and
console-ui's theme row) instead of the Hub shell, so it uses Hub's theme
without starting alert subscriptions.
It reads the promotion SQLite database and saved reports through a read-only API
on port 7343. It needs no site credentials, Grafana, or Temporal server.
Use `--state-dir`, `--port`, and `--api-port` to select local storage and ports.

The page opens on the latest full run, including later retries and corrections.
Its verdict is a glyph and word; a figure strip shows completed actions,
unresolved outcomes, sources not run and today's recorded AI and CAPTCHA
spend. Each source's outcome, each sweep's status and each history entry is
likewise a glyph and word, in console-ui tables.
Sources are grouped as working, disabled (missing setup/access or paused), or
needing attention. Normal cooldowns count as correct skips; a failed action,
unconfirmed effect or unresolved cleanup failure prevents a pass. Successful
retries and verified corrections count as working; recovery details remain in
expandable receipts and history.
An access failure is an error on its first occurrence. Two consecutive failed
executions automatically pause publishing and appear as disabled; verified
success resets that streak. Cooldown skips and previews do not count as failures.
Disabled sources and cooldown reasons expand on demand; receipts and filtered
history live beneath the summary. Targeted follow-ups do not replace the full
run. Older journals infer full scope only when they cover the current inventory.
Existing reports have unknown mode/timing where those were not recorded.
Sources omitted from a run are not skips. New local runs record scope, queued
targets, phases, outcomes and heartbeats; the page polls every five seconds.
Uncertain effects and locks are never cleared by viewing the page. Historical
receipts describe verification at the recorded time, not current visibility.

Each source shows its last started publishing run, most recent confirmed action,
and next expected scheduled opportunity in Pacific time. Previews, unstarted
inventory skips and report save times do not advance the last-run column; a
later failure does not erase the last success. The scheduled forecast reads the
live dispatch schedule and current enabled audience, then applies the runner's
cooldown, preferred posting window and daily attempt cap. It is an opportunity,
not a reserved execution: runtime availability and spend limits still apply.
Paused, disabled, held or manually run sources show the reason instead of a
date. If an older producer omits timing observations, the page derives run and
success times from the recorded execution batches and confirmed action history.
Its next planned column says `Schedule data unavailable` until the producer can
observe the schedule; the raw recorded cooldown is never presented as a planned
run.

Each source also shows its last 30 Pacific days as one cell per day. A filled
cell is a day with a confirmed post, darker for more; a heavy outline is a day
with a failed run, and a day can be both. A short bar is a run that posted
nothing and did not fail. Each publishing occurrence counts once and its
recorded attempt decides it, so a run that failed and was later confirmed is a
post. An unconfirmed attempt counts as a failure only after its run has ended,
never while that run is still in progress. Skips, previews, reconciliation and
cleanup are not activity. Confirmed
posts are known for all time, but failed and no-post runs are known only as far
back as the retained run batches, so an empty day older than the oldest batch
is drawn as a baseline meaning "no run records kept" rather than as a quiet
day. The strip links to that source's history. An older producer that does not
report activity shows `Unavailable`.

The dashboard and runner are independent processes. Closing the page or stopping
its launcher does not stop promotion execution. No publishing controls or
unattended schedule are enabled by this command. Missing/invalid local storage
is shown as unavailable; viewing does not initialize a database. Receipt files
must remain beneath the state directory. From another machine, forward the
frontend port over your existing SSH connection.

From the repository root, point `DATABASE_URL` at a local PostgreSQL 18 database
and apply the Prisma migration, then:

```bash
bun install
cd packages/alert-dashboard
export DATABASE_URL="postgresql://alert-dashboard:alert-dashboard@127.0.0.1:5432/alert_dashboard_db"
export FEATURE_FLAGS_MODE=disabled
bun run generate         # Prisma client
bun run migrate:deploy   # apply the PostgreSQL schema
bun run dev
```

Required configuration is validated at startup: `DATABASE_URL` (a `postgres://`
or `postgresql://` URL for Hub's own PostgreSQL 18 database), `ALERTMANAGER_URL`,
`ALERT_DASHBOARD_WEBHOOK_TOKEN`, `GRAFANA_URL`, `GRAFANA_API_KEY`,
`OPS_INGEST_TOKEN` (at least 32 characters; the bearer token the Temporal
workflow presents), and `PROMETHEUS_URL` (the in-cluster Prometheus,
`http://prometheus-operated.prometheus:9090`), `INCIDENTS_DATABASE_URL` (a
`postgres://` URL for the incidents module's own database; Hub refuses to start
without it), and `SECURITY_DATABASE_URL` (a `postgres://` URL for the security
attack-surface module's own database; Hub refuses to start without it). Temporal
alert reporting uses the optional bootstrap DSN `TEMPORAL_ERRORS_DSN`
(legacy `TEMPORAL_BUGSINK_DSN` is the fallback). Outbound
mail uses the credential `MAIL_API_TOKEN` and bootstrap connection setting
`MAIL_API_URL`. The `llm` module uses optional
`TEMPO_URL` (`http://tempo.tempo.svc.cluster.local:3200` in the cluster) and
SeaweedFS `LLM_ARCHIVE_S3_BUCKET`, `LLM_ARCHIVE_S3_PREFIX`, `S3_ENDPOINT`,
`AWS_ACCESS_KEY_ID`, and `AWS_SECRET_ACCESS_KEY` to hydrate archived payloads.

The `llm` module proxies the LLM Gateway admin API. A route that the running
gateway does not have yet answers `501`, so its panel can say so instead of
showing zeros. Writes carry the verified operator login as `X-LLM-Admin-Actor`,
which the gateway records in its audit log.

Incident mail uses `alert-dashboard-email-enabled` (default on). Incident
sender and recipient come from `alert-dashboard-incident-email-from` /
`alert-dashboard-incident-email-to`, and digest sender and recipient come from
`alert-dashboard-digest-email-from` / `alert-dashboard-digest-email-to`.
These values are resolved through typed configuration at startup, so changing
them requires a restart. The defaults route incident mail to `alerts@sjer.red`
and digests to `digests@sjer.red`.

The flag client needs its bootstrap variables: `FEATURE_FLAGS_MODE` (`flags`
in the cluster, `disabled` locally), plus `FLAGS_URL` and `FLAGS_DEPLOYMENT`
(`alert-dashboard/prod`) in `flags` mode. Digests use the
Mail settings whenever all four are present,
independently of the incident-mail flag, and are sent synchronously with a
per-period `DigestRun` claim rather than through the alert outbox, so enabling
digests cannot drain alert email that was queued while incident mail was
off. The `DigestRun` row for each `(kind, period)` is the digest's ledger: a
request claims it, sends through `@shepherdjerred/mail` with a stable message id, and marks
it `sent` or `failed`. A repeated request for a sent period, or one skipped
while sending was still flag-gated, returns
`duplicate: true`, a failed period is retried by the next request, and a claim
older than five minutes is presumed abandoned and may be reclaimed. When
`alert-dashboard-daily-digest-quiet-clear` is enabled (default on in beta and
prod), a healthy, non-stale daily digest with zero `needsMe`, `attention`,
`newSinceLast`, and opened incidents whose prior completed daily digest was also
clear is recorded as `status = "skipped"` (`skipReason = "unchanged-clear"`)
without calling Mail, while still archiving the rendered digest for `/reports`
and advancing the `digest` cursor.

Incident mail and Alertmanager's own mail are alternatives. Hub's outbox sends
opening mail for ordinary warning and critical alerts (`alert-dashboard-email-enabled`
on), while Alertmanager's `alerts` receiver delivers webhook-only and
`mail-fallback` retains direct Mail STARTTLS mail for alerts that diagnose
Hub or its webhook (`packages/homelab/src/cdk8s/src/resources/argo-applications/observability/prometheus.ts`).
If `alert-dashboard-email-enabled` is turned off, `AlertDashboardOutboxStranded`
reports any rows queued before it was disabled, since those can neither drain
nor expire.

The API server listens on port 7341 and the Vite dev server on 7342 (proxying
`/api` and `/trpc` to 7341). The UI and tRPC transport share the same process
in production (`bun run start`).

To work on the client without any of that setup, run `bun run dev:fixture`. It
starts the same Vite dev server with hot reload, but puts the in-memory fixture
server (`e2e/server.ts`) on port 7341 in place of the real API. It needs no
database, credentials, Grafana, or Prometheus, and no prior `bun run build`.
`OPS_FIXTURE` selects the ops snapshot it serves:

| `OPS_FIXTURE`          | Snapshot                                                                                                                                                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `volume` (the default) | Production volume as the collector emits it today: about 220 signals, over 120 waiting on you, one signal per pending Renovate update                                                                                                                   |
| `volume-aggregate`     | The same world after the in-flight collector fixes: Renovate updates and healthy Renovate pull requests are one signal each, restore failures have their own kind, and `alerts.firing` carries its severity. About 115 signals, under 30 waiting on you |
| `default`              | The small snapshot the Playwright specs assert against                                                                                                                                                                                                  |

Any other value stops the fixture server at startup. The volume snapshots live
in `src/test-fixtures/ops-snapshot-volume.ts` and use the collector's real
signal ids, kinds, and metric ids, so they are also the fixtures to import in
client tests. Both carry a week of changes, about ninety, so the Review and
service timelines run past their cap. `FIXTURE_OPS_FACETS`
(`src/test-fixtures/ops-facets.ts`) provides schema-validated sample payloads
across all 13 `OpsFacets` keys (`renovate`, `github`, `analytics`, `bugsink`,
`flags`, `tracker`, `cloudflare`, `tailscale`, `golink`, `monorepo`, `cluster`,
`observability`, `temporal`); `src/dev.ts` attaches it to the local fixture
ingest and the unit, route, and PostgreSQL integration suites share it. While
`OPS_FIXTURE` is set the fixture server re-ingests its snapshot every five
minutes, as the collector does, so a long-running session never goes stale.
Series charts and alert ledger pages show the fixture server's fixed sample
data.

### API surface (tRPC primary, REST serve-both)

Hub's browser UI (`@trpc/tanstack-react-query`), `packages/toolkit` (`alerts`, `ops`, `promotion news`), and `packages/temporal` Hub publishers call Hub's typed tRPC router at `/trpc` (contract exported as `@shepherdjerred/alert-dashboard/trpc-contract`). All legacy REST endpoints stay mounted beside tRPC sharing the exact same underlying services, auth guards, and metrics until Prometheus confirms zero requests on each deprecated route.

#### tRPC procedures (`/trpc`)

| Namespace / Procedure                                                                                     | Kind         | Auth / guard                                     | Purpose                                                                                               |
| --------------------------------------------------------------------------------------------------------- | ------------ | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `summary.get`, `alerts.list`, `alerts.byId`, `events.list`, `previews.get`, `system.status`               | query        | Tailnet read                                     | Alert ledger, Grafana alert previews, and system health                                               |
| `events.live`, `changes`                                                                                  | subscription | Tailnet SSE (`ChangeBus`, 15 s ping)             | Shared live invalidation stream (`webhook`, `reconciliation`, `email`, `retention`, `ops`, `reports`) |
| `retention.purge`                                                                                         | mutation     | Bearer `OPS_INGEST_TOKEN`                        | Prunes expired webhook deliveries and snapshot runs                                                   |
| `ops.snapshot`, `ops.facets`, `ops.facet`, `ops.changes`, `ops.serviceDetail`, `ops.series`, `ops.review` | query        | Tailnet read                                     | Ops overview, latest-only facets, change timeline, service detail, Prometheus series, review          |
| `ops.putCursor`                                                                                           | mutation     | Tailnet write (`consumer: "web"`)                | Updates the browser's "mark all seen" cursor                                                          |
| `ops.ingestSnapshot`, `ops.triggerDigest`                                                                 | mutation     | Bearer `OPS_INGEST_TOKEN` (8 MiB body cap)       | Temporal snapshot/facet ingest and idempotent daily/weekly digest trigger                             |
| `ci.get`                                                                                                  | query        | Tailnet read (`alert-dashboard-ci-jobs-enabled`) | Latest Woodpecker/Kueue sample and finish estimates                                                   |
| `ci.ingestSample`, `ci.getTimings`, `ci.storeTimings`                                                     | query/mut    | Bearer `OPS_INGEST_TOKEN`                        | Temporal CI dashboard collector sample and timing history sync                                        |
| `reports.overview`, `reports.feed`, `reports.runById`, `reports.digestByPeriod`, `reports.incidentById`   | query        | Tailnet read                                     | `/reports` overview, unified feed, and run/digest/incident-mail inspectors                            |
| `reports.ingestRuns`                                                                                      | mutation     | Bearer `OPS_INGEST_TOKEN` (8 MiB body cap)       | Temporal report run batch upsert                                                                      |
| `investigate.metrics`, `investigate.logs`, `investigate.traces`, `investigate.traceById`                  | query        | Operator verification + shared 6-slot semaphore  | Interactive PromQL, LogQL, and Tempo TraceQL queries                                                  |
| `promotion.overview`, `promotion.history`, `promotion.redditPosts`                                        | query        | Tailnet read (forwarded with `OPS_INGEST_TOKEN`) | The Storm promotion overview, history, and Reddit outreach post decisions                             |
| `promotion.newsDraft`, `promotion.newsReview`                                                             | query/mut    | Operator verification (24 KB cap on review)      | Private Storm news draft read and operator review actions                                             |
| `search.query`, `search.railStatus`                                                                       | query        | Tailnet read                                     | Federated Hub command-palette search and shell rail status                                            |

#### Remaining HTTP / REST routes and deletion gate

Every HTTP request records `alert_dashboard_http_request_duration_seconds{method,route,status}` (with bounded Hono route templates) and every tRPC call records `alert_dashboard_trpc_requests_total{procedure,type,result}`. Before deleting any **Serve-both (deprecated)** route below, verify its deletion gate reads zero over a full scrape/schedule window (at least 7 days):

```promql
sum by (method, route) (
  increase(alert_dashboard_http_request_duration_seconds_count{route=~"/api/v1/.*|/internal/v1/.*"}[7d])
)
```

| Route                                                                 | Lifecycle status                        | tRPC replacement / reason kept                                                                                                  |
| --------------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `GET /healthz`, `GET /readyz`, `GET /readyz/:id`, `GET /metrics`      | **Keep (fixed outside protocol)**       | Kubernetes liveness/readiness probes and Prometheus scrape                                                                      |
| `POST /internal/v1/alertmanager/events`                               | **Keep (fixed outside protocol)**       | Alertmanager v4 webhook (bearer `ALERT_DASHBOARD_WEBHOOK_TOKEN`)                                                                |
| `POST /api/theme`                                                     | **Keep (fixed cross-console protocol)** | Shared cross-console server theme cookie                                                                                        |
| `GET /api/v1/search`, `GET /api/v1/rail-status`                       | **Keep (cross-console Option A CORS)**  | Served with `tailnetReadOnlyCors` for standalone consoles' Option A shell (`search.query` / `search.railStatus` for Hub itself) |
| `GET /api/v1/promotion/evidence/:hash`                                | **Keep (binary/file download)**         | Sandboxed evidence file link opened directly by the browser                                                                     |
| `POST /internal/v1/retention/purge`                                   | **Serve-both (delete at 0 reqs)**       | Replaced by `retention.purge`; gate on `route="/internal/v1/retention/purge"`                                                   |
| `POST /internal/v1/ops/snapshots`                                     | **Serve-both (delete at 0 reqs)**       | Replaced by `ops.ingestSnapshot`; gate on `route="/internal/v1/ops/snapshots"`                                                  |
| `POST /internal/v1/ops/ci`                                            | **Serve-both (delete at 0 reqs)**       | Replaced by `ci.ingestSample`; gate on `route="/internal/v1/ops/ci"`                                                            |
| `GET` & `POST /internal/v1/ops/ci/timings`                            | **Serve-both (delete at 0 reqs)**       | Replaced by `ci.getTimings` / `ci.storeTimings`; gate on `route="/internal/v1/ops/ci/timings"`                                  |
| `POST /internal/v1/digests/:kind`                                     | **Serve-both (delete at 0 reqs)**       | Replaced by `ops.triggerDigest`; gate on `route="/internal/v1/digests/:kind"`                                                   |
| `POST /internal/v1/reports/runs`                                      | **Serve-both (delete at 0 reqs)**       | Replaced by `reports.ingestRuns`; gate on `route="/internal/v1/reports/runs"`                                                   |
| `GET /api/v1/reports/overview`                                        | **Serve-both (delete at 0 reqs)**       | Replaced by `reports.overview`; gate on `route="/api/v1/reports/overview"`                                                      |
| `GET /api/v1/reports/feed`                                            | **Serve-both (delete at 0 reqs)**       | Replaced by `reports.feed`; gate on `route="/api/v1/reports/feed"`                                                              |
| `GET /api/v1/reports/runs/:id`                                        | **Serve-both (delete at 0 reqs)**       | Replaced by `reports.runById`; gate on `route="/api/v1/reports/runs/:id"`                                                       |
| `GET /api/v1/reports/digests/:kind/:periodKey`                        | **Serve-both (delete at 0 reqs)**       | Replaced by `reports.digestByPeriod`; gate on `route="/api/v1/reports/digests/:kind/:periodKey"`                                |
| `GET /api/v1/reports/incidents/:id`                                   | **Serve-both (delete at 0 reqs)**       | Replaced by `reports.incidentById`; gate on `route="/api/v1/reports/incidents/:id"`                                             |
| `GET /api/v1/ops/snapshot`                                            | **Serve-both (delete at 0 reqs)**       | Replaced by `ops.snapshot`; gate on `route="/api/v1/ops/snapshot"`                                                              |
| `GET /api/v1/ops/facets`                                              | **Serve-both (delete at 0 reqs)**       | Replaced by `ops.facets`; gate on `route="/api/v1/ops/facets"`                                                                  |
| `GET /api/v1/ops/facets/:key`                                         | **Serve-both (delete at 0 reqs)**       | Replaced by `ops.facet`; gate on `route="/api/v1/ops/facets/:key"`                                                              |
| `GET /api/v1/ops/ci`                                                  | **Serve-both (delete at 0 reqs)**       | Replaced by `ci.get`; gate on `route="/api/v1/ops/ci"`                                                                          |
| `GET /api/v1/ops/changes`                                             | **Serve-both (delete at 0 reqs)**       | Replaced by `ops.changes`; gate on `route="/api/v1/ops/changes"`                                                                |
| `GET /api/v1/ops/services/:id`                                        | **Serve-both (delete at 0 reqs)**       | Replaced by `ops.serviceDetail`; gate on `route="/api/v1/ops/services/:id"`                                                     |
| `GET /api/v1/ops/series`                                              | **Serve-both (delete at 0 reqs)**       | Replaced by `ops.series`; gate on `route="/api/v1/ops/series"`                                                                  |
| `PUT /api/v1/ops/cursor`                                              | **Serve-both (delete at 0 reqs)**       | Replaced by `ops.putCursor`; gate on `route="/api/v1/ops/cursor"`                                                               |
| `GET /api/v1/ops/review`                                              | **Serve-both (delete at 0 reqs)**       | Replaced by `ops.review`; gate on `route="/api/v1/ops/review"`                                                                  |
| `GET /api/v1/{summary,alerts,alerts/:id,events}`                      | **Serve-both (delete at 0 reqs)**       | Replaced by `summary.get`, `alerts.{list,byId}`, `events.list`; gate on each `route="/api/v1/..."`                              |
| `GET /api/v1/investigate/{metrics,logs,traces,traces/:traceId}`       | **Serve-both (delete at 0 reqs)**       | Replaced by `investigate.{metrics,logs,traces,traceById}`; gate on each `route="/api/v1/investigate/..."`                       |
| `GET/POST /api/v1/promotion`, `/api/v1/promotion/*` (except evidence) | **Serve-both (delete at 0 reqs)**       | Replaced by `promotion.{overview,history,redditPosts,newsDraft,newsReview}`; gate on `route="/api/v1/promotion*"`               |

Snapshot retention runs inside ingest, not on a timer: the latest snapshot is
kept, plus the earliest sample in each UTC hour for
`OPS_POLICY.snapshotHistoryDays`. `OpsFacet` storage is latest-only:
`PrismaOpsRepository` (`src/infrastructure/prisma-ops-repository.ts`) upserts
one row per `FacetKey` in the `OpsFacet` table inside the ingest transaction,
retains no historical facet rows, and serves reads from an in-memory facet
cache hydrated from PostgreSQL on demand. `PrometheusSeries`
(`src/infrastructure/prometheus-series.ts`) bounds upstream range queries with a
6-concurrency abort-aware semaphore, singleflight deduplication across
concurrent subscribers (aborting upstream only when all subscribers abort), and
a 30-second TTL cache (up to 256 entries). `/metrics` adds
`alert_dashboard_http_request_duration_seconds{method,route,status}`,
`alert_dashboard_trpc_requests_total{procedure,type,result}`,
`alert_dashboard_ops_ingest_total{result}`,
`alert_dashboard_ops_last_ingest_timestamp_seconds`,
`alert_dashboard_ops_digest_total{kind,result}`, and the shared
`feature_flag_*` series.

The ledger writes only what changed. Reconciliation runs every 15 seconds,
but an occurrence present in consecutive snapshots with the same labels,
annotations, and suppression is not rewritten; label rows are diffed rather
than replaced. Its `lastSeenAt` is derived at read time from the latest
successful `SnapshotRun`, and frozen into the row when reconciliation first
records it missing. An unchanged snapshot writes only its `SnapshotRun` row.

An hourly retention pass deletes webhook deliveries (with their occurrence
links) once their 90-day raw-payload retention expires, and snapshot runs
older than 24 hours, always keeping the latest run and latest successful run.
It deletes in batches of 1,000 so each transaction stays short.

Hub connects to PostgreSQL 18 via Prisma 7's `@prisma/adapter-pg` driver adapter
(`prisma-client.ts`). During step 1 of the PostgreSQL cutover, the
`sqlite-import` init container runs `bun run sqlite:import` against the legacy
read-only `/data` PVC (`alert-dashboard.db`), copies
all 14 tables in one PostgreSQL transaction, verifies exact row counts,
field-level spot checks, and read-path parity, and records a
`sqlite_cutover_state` completion marker so subsequent restarts exit
immediately without touching SQLite.

Webhook deliveries retain Alertmanager's `truncatedAlerts` count in their API
evidence. Opening email lists at most 25 accepted occurrences and states both
the remaining accepted count and any upstream Alertmanager truncation; every
accepted occurrence remains in the PostgreSQL ledger.

## Scripts

Turbo's `generate` task produces the Prisma client before `build`, `test`,
`typecheck`, and `lint`; run those through Turbo from the repository root, or
run `bun run generate` first. `test:extended` / `test:postgres` run the
PostgreSQL 18 ledger and SQLite cutover integration suites.

| Command                      | What it does                                                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------------ |
| `bun run dev`                | API server + Vite dev server                                                                     |
| `bun run dev:fixture`        | Fixture server + Vite dev server; no database or credentials (see `OPS_FIXTURE`)                 |
| `bun run start`              | Production server (`src/server/index.ts`)                                                        |
| `bun run build`              | Vite production build                                                                            |
| `bun run generate`           | Generate the Prisma client                                                                       |
| `bun run typecheck`          | TypeScript (native `tsc`)                                                                        |
| `bun run test`               | Unit tests (`bun run test src`)                                                                  |
| `bun run test:extended`      | Extended-tier PostgreSQL 18 integration tests (`postgres.integration.test.ts` & `sqlite-import`) |
| `bun run test:postgres`      | Generate Prisma client and run PostgreSQL 18 + SQLite cutover integration suites                 |
| `bun run test:e2e`           | Playwright tests against the fixture server (`e2e/server.ts`)                                    |
| `bun run lint`               | Oxlint plus the architecture check                                                               |
| `bun run check:architecture` | dependency-cruiser layering rules (`check-architecture` from `packages/architecture`)            |
| `bun run migrate:deploy`     | Apply Prisma migrations (`prisma migrate deploy`)                                                |
| `bun run sqlite:import`      | One-shot read-only SQLite -> PostgreSQL cutover importer and parity verifier                     |
| `bun run docker:build`       | Build the production image locally (`alert-dashboard:dev`)                                       |

### Cancel incident email safely

`email:cancel-incident` is dry-run by default. It selects only unsent,
uncanceled outbox messages created in the explicit window where every linked
occurrence is `TemporalWorkflowFailed`. Confirmed cancellations atomically
record their time, operator, and reason; they do not delete ledger evidence.
The email worker atomically claims an outbox row before calling Mail, and
cancellation matches active unclaimed rows plus claims expired for five
minutes, so an in-flight send cannot race cancellation while an abandoned
claim can still be cleaned up. Claims are reclaimable after a process restart.
Delivery is therefore at-least-once: reclaiming a claim takes advantage of the
mail broker's `idempotencyKey`, and the claim token prevents
that stale worker from recording the reclaimed row's result.

```bash
bun run email:cancel-incident -- \
  --database "$DATABASE_URL" \
  --from 2026-08-29T22:47:35Z \
  --to 2026-08-30T19:39:00Z \
  --operator <operator> \
  --reason "Scout retry amplification incident"

# Repeat the reviewed command with --confirm to apply it. A claimed row is
# excluded and remains owned by the sender.
```

Pass `--alertname <name>` to target a different incident. `--all-alertnames`
instead cancels every pending row in the window regardless of alertname,
including rows carrying no occurrences at all — a truncation notice, or one
whose occurrences were since pruned. Those rows are unreachable by any
alertname and nothing else can ever clear them, but the flag also cancels
unrelated warning and critical notifications, so it is opt-in and cannot be
combined with `--alertname`.

## Architecture

The source tree is layered hexagonally and the layering is enforced by
dependency-cruiser (`dependency-cruiser.config.cjs`, run via
`check:architecture` as part of `lint`):

- `src/domain` — pure domain types and logic; may not import any other layer
- `src/application` — use cases over domain types; may not import adapters
- `src/infrastructure` — Prisma, Alertmanager, Grafana, and Mail adapters;
  may not import transports
- `src/server` — Hono HTTP server and tRPC router; may not import the client
- `src/client` — React UI; may only take type-only imports from the server

`src/shared` holds the Zod API contracts both sides parse (`ops-schema.ts` for
the ops, facet, and series routes), and `src/test-fixtures` holds the
ops-model-valid fixture snapshots, `FIXTURE_OPS_FACETS` (`ops-facets.ts`), and
in-memory adapters that the unit tests, `dev:fixture`, and the Playwright
fixture server share.

Circular dependencies are forbidden anywhere in `src/`.

### Severity and page primitives

Hub has one severity vocabulary, console-ui's `ok`, `info`, `unknown`,
`warning` and `error`, and shows it one way: console-ui's `StatusGlyph`, an
icon in the severity colour beside its word, never colour alone. The alert
ledger's own severities map onto it in `src/client/ledger-severity.tsx`: a
`critical` alert is the `error` tone and keeps the word "Critical", and a house
chore's priority reads "Urgent" or "Chore". Every element that carries a
severity exposes it as `data-sev="<tone>"`, which console-ui turns into the
glyph colour (`--ui-sev`) and a text-safe colour (`--ui-sev-ink`); Hub's styles
key severity colours on that attribute, not on per-component class names.

The shared page pieces live in `src/client/ops/ops-ui.tsx`. `PageHeading` is
console-ui's `HeaderBar` across the top of the panel: the title as the page's
`<h1>`, an optional muted line saying what the page covers, and the page's
controls (range tabs, buttons, its verdict) at the right. `MetricStrip` lays
`MetricTile`s out as one description list of figure cells; `GlanceTiles` is
Home's strip of linked headline figures. `SectionSummary` shows an area's
verdict as a glyph and word with its metrics as a strip;
`StatusBanner` is a quiet verdict row; `RangePicker` is console-ui's `Tabs`
radio group. `src/styles/primitives.css` styles them.

### Modules

The app is composed from modules. Ops and the alert ledger are the built-in
`core` module: they stay in the layered tree above and keep their root-level
URLs. Every other module is a self-contained area with its own URL prefix.

| Half   | Contract                        | Composition root        | Where it is served                                            |
| ------ | ------------------------------- | ----------------------- | ------------------------------------------------------------- |
| Client | `src/client/platform/module.ts` | `src/client/modules.ts` | Nav, commands and search under the module's `basePath`        |
| Server | `src/server/platform/module.ts` | `src/server/modules.ts` | `/api/<id>/*`, `/api/<id>/trpc`, and readiness `/readyz/<id>` |

A client module declares `id`, `title`, `icon`, `basePath` and `nav`, plus
optional `commands`, `search`, and `homeCards`. Its pages are routes in the
static route tree, `src/client/router.tsx`: TanStack Router with code-based
routes, every one under the shell. A route that reads search parameters
declares them as a `zodSearch` from `src/client/routes/search.ts` (or the
module package's own, such as `@shepherdjerred/incidents/hub-search`), and
the page reads them through the same validator with console-client's
`useRouteSearch`; a value that does not parse is dropped and the page falls
back to its default. Path parameters are parsed with Zod too. Retired URLs
(`/overview`, `/delivery`, renamed service ids) redirect with their query
string and fragment. The router restores scroll on Back and moves focus to the
new page's title (`#main-heading`) after each navigation. Home renders
every module's `homeCards` in module order, then its launcher of other apps
and tools. The core module's one card is the whole ops overview
(`src/client/ops/home-overview.tsx`), so another module's cards sit between it
and the launcher. The ⌘K command palette
(`src/client/platform/palette.tsx`) lists every module's nav entries and
`commands` and calls each `search` with the debounced query; the core module
searches catalog services and recent alerts. The shell navigation is
generated from the composition root. Only `core` may use an empty `basePath`;
the registry refuses duplicate ids and a `basePath` that collides with another
module or a server path, and the router refuses a nav entry that opens no
route, at startup.

The shell (`src/client/shell.tsx`) is the shared console shell from
[`@shepherdjerred/console-ui`](../console-ui/README.md): a quiet sidebar beside
an inset panel that holds the page. The sidebar opens with the app switcher (a
menu of every console in `CONSOLE_LINKS` from
`@shepherdjerred/ops-model/tool-links.ts`, Hub marked current, each opening in
the same tab) and the search button for the palette, then the grouped pages,
then the theme row. Hub's look is console-ui's stylesheet and tokens: Hub's
own sheets (`src/styles/`, and `src/client/promotion/promotion.css`) use the
shared `--ui-*` custom properties directly, and `src/client/theme.ts` is
console-ui's theme store under the `ops-theme` key.
Charts take their axis, grid and threshold colours from the same tokens.
Berkeley Mono comes with console-ui's stylesheet, bundled as a hashed
`/assets/` file like every other client asset; Hub serves no `/fonts/` path.

The sidebar groups visible `nav` entries by `group`, which defaults to the
module's `title`. Modules with the same group share a heading.
`HUB_NAV_GROUP_ORDER` orders the headings. New groups follow in declaration
order. Within a group, `sidebarOrder` places numbered entries first. The
optional page `title` gives its full name outside the group.

A page with `sidebar: false` stays in the command palette. For example,
open **Search and commands** to visit **History**. In a browser test, use
that flow for a hidden page. If a page contains its own link with the same
name, scope its locator to the relevant section. The client conformance test
checks direct link clicks against the browser suite's registry.
The registry rejects blank groups, duplicate targets and undeclared routes.

Temporal tests consume Hub's `./trpc-contract` through `build:library`.
Keep server code, shared types and the Prisma schema in that dependency.
Client-only edits still invalidate the Vite build, browser checks and
Temporal's lint and typecheck.

To check Home before submitting, run
`bunx turbo run test:e2e:home --filter=@shepherdjerred/alert-dashboard`
from the repository root. A single Chromium worker runs the light-theme
accessibility check, the desktop and phone height limits and the first-screen
Areas check. Keep `e2e/home-checks.txt` in sync when renaming these tests.
The full Hub browser suite still runs on main.

At 900px and narrower the sidebar gives way to Hub's top bar (menu button,
app switcher, search and theme) whose menu button opens the same groups in a
modal drawer. Every page renders its own `<main>` inside the panel's content
container, which is a size container named `content`: page layouts respond to
its width with `@container content (...)` rather than to the viewport, because
the sidebar makes the two differ. The document scrolls, never the panel, so
page-height checks measure the document.

A server module declares `id` and `register(app)`, plus optional `trpc`,
`ready`, and `close`. Modules mount before the `/api/*` catch-all, so an
unmatched module path still returns the shared JSON 404. `/readyz` reports the
core database only, so one module's outage does not take the pod out of
service; `/readyz/<id>` reports a single module.

A small module lives in `src/modules/<id>/`. To add one:

1. Add its id to `MODULE_IDS` in `architecture.config.ts`. That generates the
   module's boundary: it may not import the core `domain`, `application`, or
   `infrastructure` layers, or any other module.
2. Commit a negative fixture `architecture-fixtures/modules-<id>-<what>.ts`
   that breaks the boundary.
3. Register its halves in the two composition roots.

A module is one layer to the architecture checker, which refuses nested
layers, so a module cannot declare its own inner client and server layers.

Experiments is an Ops module at `/experiments`, with list, draft and detail
pages shared with the standalone Experiments service. Hub's `/api/experiments`
adapter verifies the Tailscale operator and checks the origin of browser
writes before forwarding an experiment operation with the operator's identity.
The Experiments service owns its database and audit history. Its readiness
appears at `/readyz/experiments`. Due reviews appear on Home through Ops Snapshot
and link to the Experiments queue.

A module that needs its own storage stays a separate workspace package that
exports `./hub-server` and `./hub-client`. Its `src/modules/<id>/` adapter
checks those exports with `satisfies` against the two module contracts, so
the storage never enters this package.

`src/modules/incidents/` is the first storage-backed module, and the first
that takes writes from the browser. Its package,
[`@shepherdjerred/incidents`](../incidents/README.md), owns its PostgreSQL
database, schema, migrations, domain rules, and pages; this package never sees
them.

| Piece                 | Where                                                                                                                                                                        |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server half           | `server.ts` calls `createIncidentsHubServer` with `INCIDENTS_DATABASE_URL`, `ALERT_DASHBOARD_WEBHOOK_TOKEN` (Alertmanager receiver), `OPS_INGEST_TOKEN`, and `APP_HOSTS.hub` |
| Flags                 | The module's default reader, which is Hub's process-wide flag client (`alert-dashboard/prod`)                                                                                |
| Client half           | `client.tsx` checks `incidentsHubClient`: routes under `/incidents`, one **Incidents** row in the Alerts group, a Home card, and palette search and commands                 |
| Readiness             | `/readyz/incidents` pings the incidents database; `/readyz` does not                                                                                                         |
| `dev:fixture` and e2e | `createFixtureIncidentsServerModule()` wraps `createIncidentsFixtureHubServer()`, an in-memory module with seeded incidents                                                  |
| Image                 | The `Dockerfile` copies `packages/incidents`, generates its Prisma client in the build and runtime stages, and the smoke stage runs its `prisma --version`                   |
| Migrations            | Applied by an init container with `prisma migrate deploy` from `packages/incidents`                                                                                          |

The incident pages import only the package's shared contract, speak tRPC's
HTTP format over `fetch`, and style themselves with console-ui tokens plus
Hub's page-frame classes (`page-heading`, `eyebrow`, `back-link`,
`block-heading`, and the loading, empty, and error states).

`src/modules/security/` follows the same storage-backed pattern for
[`@shepherdjerred/security`](../security/README.md) (`id: "security"`, mounted
at `/security`, `/api/security`, and `/readyz/security`), connecting to
`SECURITY_DATABASE_URL` and providing an in-memory seeded fixture via
`createFixtureSecurityServerModule()`.

`src/modules/merge/` mounts the [Merge queue](../merge/README.md) at
`/merge`, `/api/merge` and `/readyz/merge`. The browser is read-only.
Operator requests use Hub's verified ingress, and the worker and each
automated submitter use separate credentials. The server module is inactive
when its database and worker credentials are absent. Run
`bun run migrate:merge` before enabling a configured worker.

Open **Agents → Graph** at `/agents/graph` to explore the fleet, focus on
one agent or group sessions by machine. Select a PR and follow its queue
link to the Merge map or timeline. The owner link in the selected PR's
history returns to the agent. Inferred connections are labeled.

The managed flag `alert-dashboard-hub-graphs-enabled` controls both views.
Turning it off restores the previous Merge board and Agents navigation.
Apply Merge migration 007 before serving the activity endpoint. Older
worker events still render with the timing and evidence available to Hub.
