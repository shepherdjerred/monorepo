# Flags

The flag service stores one document per deployment a workload reads. Prod-only
workloads have one document. Scout and Karma have a second document because a
second workload reads one. Storm forum and storm brain share `storm/prod`.
A document is a list of boolean flags with ordered segment rollouts, or
variant flags whose value is one string, encoded and typed per key by the
value-schema registry in `@shepherdjerred/feature-flags`.

`FLAGS_ACTIVE` is `true`, so Delivery deploys `flags/prod` on its own PostgreSQL
cluster (`flags-postgresql`, 32Gi `zfs-ssd-lz4`, backed up by Velero as
`pgdata-flags-postgresql-0`) through Prisma 7 (`@prisma/adapter-pg`) as the
authoritative feature-flag service. During the SQLite-to-PostgreSQL cutover
(step 1), the legacy `flags-data` volume stays mounted read-only at
`/var/lib/flags` for the one-shot verified importer.

## Releases

A release keeps evaluation available. The Deployment rolls with `maxSurge: 1`
and `maxUnavailable: 0`: the incoming pod shares `flags-postgresql` beside the
outgoing pod, and the kubelet's readiness probe is `GET /readyz` on the
evaluation listener (`7361`).

- **Store.** On PostgreSQL, writes lock the deployment row with `FOR UPDATE` in
  one transaction; in SQLite fallback mode, `PRAGMA busy_timeout` (5 s) and
  `BEGIN IMMEDIATE` serialize concurrent writers. In both stores, a write gated
  on a revision another process replaced is a revision conflict, never a lost
  update, and reads check the stored revision so cached documents follow
  another pod's writes.
- **Readiness.** `/readyz` on both listeners also asks PostgreSQL `SELECT 1`
  (`src/readiness/database.ts`) and returns 503 when it does not answer in 750 ms, below
  the kubelet's 1 s. Probes share one check at a time on one connection of
  their own, so they never take one from evaluations. The pod leaves the
  Service after three failures 10 s apart, and one success returns it.
  Consumers lose nothing: every snapshot and evaluation starts with a revision
  read, so without PostgreSQL each would answer 500, and the flag clients treat
  a refused connection and a 5xx alike (the last snapshot, or call-site
  defaults until there is one). Leaving the Service covers both ports, so the
  operator UI is unreachable meanwhile. `/healthz` never asks the database: a
  restart would not bring it back. `flags_database_unreachable` logs the
  error class and codes (`timeout`, `AuthenticationFailed`, SQLSTATE), never
  the message. A database that takes longer than 750 ms for three probes in a
  row also takes the pod out, even if slow evaluations would still have
  succeeded.
- **Dead connections.** The server's own pool is bounded too
  (`FLAGS_SERVING_LIMITS` in `src/readiness/postgres-pool.ts`): PostgreSQL cancels a statement after 5 s, and a
  connection that has not answered in 6 s is closed. That alone recovers
  slowly after the network silently drops connections: each read finds one
  dead connection, until the 30 s idle timeout has closed the rest. So a
  snapshot or evaluation read that gets no answer in 1 s, or whose connection
  was lost, closes the idle connections that have not answered since and runs
  once more (`src/readiness/read-recovery.ts`). The first read after a drop is
  answered in about 1 s, or about 6 s when 25 or more stuck reads hold the
  whole pool. Connections in use are never closed, writes are never repeated,
  and a refused connection or a cancelled statement is not retried. While
  PostgreSQL does not answer at all, a read fails with a 500 after 8.5 s, and
  at once when connections are refused. The SQLite importer runs without these
  limits.
- **Slow database.** The first run of a repeated read is not cancelled, so it
  finishes, or PostgreSQL cancels it at 5 s, and whichever run answers first is
  used. If the first run turns out to have been alive, or the repeat gets no
  answer either, the server repeats no unanswered read for 30 s. A slow
  database is therefore asked twice only by the reads that start before the
  first late answer. A connection known to be lost is still replaced.
- **Seeing it.** `flags_database_idle_connection_resets_total` counts resets,
  and `flags_database_read_retries_total{outcome}` counts repeated reads:
  `answered` means dead connections were replaced, `slow` that the database
  was only slow, and `failed` that it did not answer at all. Each reset also
  logs `flags_database_idle_connections_reset` with the number closed.
- **Drain.** `FLAGS_POD_NAME` (the downward API) turns on the shutdown drain
  (`src/drain.ts`). On `SIGTERM` both listeners keep serving, `/readyz` on each
  returns 503 `draining`, and every response carries `Connection: close` so
  pooled clients reconnect through an updated proxy. The process stops once
  the `flags` EndpointSlices show its own endpoint not ready and another ready,
  and no request (other than probes and scrapes) has arrived for 2 s; without
  that evidence it stops after 25 s. It reads the slices with the projected
  token in `FLAGS_INGRESS_IDENTITY_DIR` (Role `flags-drain-observer`). Without
  `FLAGS_POD_NAME` a signal stops the process at once.

## HTTP

The primary listener starts through
[`@shepherdjerred/console-server`](../console-server/): `GET /healthz` and
`GET /readyz` answer the probes, every request (except probes and scrapes)
logs one JSON line, and `GET /metrics` renders its registry. That registry
carries `service="flags"`, the process metrics prefixed `flags_`,
`flags_http_request_duration_seconds{method,route,status}` for every request on
the primary listener (tRPC, the client build, `/v1`; `route` is the Hono route
pattern), `flags_http_requests_total{surface,api,route,status}` for the `/v1`
API (`api="rest"`) and the evaluation procedures (`api="trpc"`, `route` is
`snapshot` or `evaluate`) on both listeners with bounded route labels, and
gauges for stored deployments, revisions, and flag counts read on each scrape.

Credentialless routes reject an `Authorization` header:

- `GET /v1/deployments/:catalog/:stage/snapshot` returns the document and an
  `ETag`. `If-None-Match` returns 304.
- `POST /v1/evaluate` with `{ deployment, key, context }` returns
  `{ enabled }` for a boolean. A missing flag is 404 `FLAG_NOT_FOUND`. A
  variant flag is 400. `enabled: false` is a successful answer.

When `FLAGS_EVALUATION_PORT` is set (`7361` in production), a second listener
mounts only `/healthz`, `/readyz`, `/v1/deployments/:catalog/:stage/snapshot`,
`/v1/evaluate`, and the [evaluation procedures](#evaluation-api-trpc) at
`/trpc`. It rejects any `Authorization` header on `/v1/*` and `/trpc` with 401,
never reads `Tailscale-User-Login`, and omits management routes and the
operator UI so in-cluster consumer NetworkPolicies can open evaluation without
exposing management. The primary `PORT` (`7360`) serves all routes, including
tailnet evaluation, management, and the browser UI.

### Evaluation API (tRPC)

The snapshot and evaluate routes are also tRPC procedures, on the same
handlers (`src/evaluation.ts`) and with the same credentialless rule. The
router and its input schemas live in `@shepherdjerred/feature-flags`
(`src/flags-evaluation-router.ts`), so the client package that calls it does
not depend on this one.

| Procedure             | Mirrors                       | Listeners      |
| --------------------- | ----------------------------- | -------------- |
| `evaluation.snapshot` | `GET …/snapshot`              | `7361`, `7360` |
| `evaluation.evaluate` | `POST /v1/evaluate` (a query) | `7361`         |

`evaluation.snapshot` takes `{ deployment: "catalog/stage", knownRevision? }`
and returns `{ kind: "snapshot", deployment, revision, flags }`, or
`{ kind: "not-modified", revision }` when `knownRevision` is current (REST's
304). `evaluation.evaluate` takes the REST body and returns `{ enabled }`. An
unknown deployment or a missing flag is `NOT_FOUND`, a variant flag is
`BAD_REQUEST`, and a request carrying `Authorization` is `UNAUTHORIZED`, with
the REST messages. Consumer reads on the evaluation listener count in `usage`
as REST's do.

The management listener serves `evaluation.snapshot` on its `/trpc` beside
the management procedures for the Temporal repo worker, whose `FLAGS_URL` is
`7360`. Its identity scheme answers an unnamed request (no credential, not
from the trusted proxy) as anonymous rather than refusing it, so this one
procedure can serve it; every management route and procedure still refuses it
with 401 `authenticated private ingress required`.

Management routes require the brokered `FLAGS_MACHINE_TOKEN` or a tailnet
operator login (`FLAGS_OPERATOR_LOGINS`) inserted by the verified Tailscale
ingress proxy (`FLAGS_INGRESS_IDENTITY_DIR` in Kubernetes, which fences the
`flags-flags-ingress-ingress` UID, StatefulSet controller, and ready proxy Pod
IP on each human request) or a local proxy matching `FLAGS_TRUSTED_PROXIES`.
`FLAGS_TRUSTED_PROXIES` accepts comma-separated exact IP addresses (`127.0.0.1`,
`::1`) and CIDR subnets matched with `node:net` `BlockList`, normalizes
IPv4-mapped IPv6 peers, and fails fast at startup on malformed entries or when
combined with `FLAGS_INGRESS_IDENTITY_DIR`. Browser writes must be same-origin
(`FLAGS_PUBLIC_ORIGIN`). The routes are list, get, `apply`, `create-missing`,
`retire`, and `diff`. `apply` and `retire` take `expectedRevision` and change
nothing when it does not match, including later flags in that request.
`create-missing` inserts absent keys and leaves an existing body as it is.

### Management API (tRPC)

The same management operations are served as tRPC procedures at `/trpc`
(`src/trpc-router.ts`; callers import the type from
`@shepherdjerred/flags/trpc-contract.ts`). They use the same identity rule as
`/v1`, through the kit's identity scheme (`flagsIdentity` in `src/auth.ts`):
the machine token, or a verified tailnet operator whose writes carry the
console's `Origin`. A machine write's audit actor is its `X-Flags-Actor` header,
as for `/v1`.

| Procedure                   | Mirrors                                           |
| --------------------------- | ------------------------------------------------- |
| `deployments.list`          | `GET /v1/deployments`                             |
| `deployments.get`           | `GET /v1/deployments/:catalog/:stage`             |
| `deployments.metadata`      | `GET /v1/deployments/:catalog/:stage/metadata`    |
| `deployments.applyFlags`    | `POST …/apply`                                    |
| `deployments.createMissing` | `POST …/create-missing`                           |
| `deployments.retire`        | `POST …/retire`                                   |
| `flags.get`                 | `GET …/flags/:key`                                |
| `flags.history`             | `GET …/flags/:key/history` (`cursor` is `before`) |
| `diff`, `usage`, `archive`  | `GET /v1/diff`, `/v1/usage`, `/v1/archive`        |

Procedures name a deployment as `deployment: "catalog/stage"`. An unknown
deployment or key is `NOT_FOUND`. A write the caller can act on is a result,
not an error: `{ kind: "saved", revision }` (with `created` for
`createMissing`), `{ kind: "conflict", revision, flags }`,
`{ kind: "invalid", issues }`, or, for `retire`, `{ kind: "missing", keys }`.
Snapshot and evaluate are the [evaluation procedures](#evaluation-api-trpc).

### REST callers

The `/v1` management routes stay, unchanged, beside tRPC until their request
count is zero (`flags_http_request_duration_seconds_count{route="…"}` across a
full release of every caller). The operator UI, `toolkit flags` and the
Temporal `flag-inventory-sync` use tRPC, so these routes have no first-party
caller:

- `GET /v1/deployments`
- `GET /v1/deployments/:catalog/:stage/flags/:key`
- `GET /v1/deployments/:catalog/:stage/flags/:key/history`
- `GET /v1/deployments/:catalog/:stage/metadata`
- `GET /v1/diff`
- `GET /v1/usage`
- `GET /v1/archive`
- `POST /v1/deployments/:catalog/:stage/retire`

`bun run check-flag-inventory` (`scripts/checks/check-flag-inventory.ts`, through
`flags-reconcile.ts` and `flags-drift.ts` in `@shepherdjerred/feature-flags`)
still calls `GET /v1/deployments/:catalog/:stage`, `POST …/apply` and
`POST …/create-missing`.

Every TypeScript consumer reads its snapshot through `FlagsProvider` in
`@shepherdjerred/feature-flags`, over REST or tRPC as `FLAGS_TRANSPORT` says
(default `rest`). The REST snapshot route is deleted once
`flags_http_requests_total{api="rest",route="snapshot"}` is zero on both
listeners across a full release of every consumer. `POST /v1/evaluate` keeps
callers that stay on REST: the Java Storm client in `packages/the-storm`, and
the `mc-harness` rollout recorder that proxies it.

`apply` and `create-missing` validate every submitted flag before touching the
database. A key absent from `managed-flag-inventory.json`, a type other than the
declared one, or a variant value that fails its registered value schema
(`@shepherdjerred/feature-flags/flag-value-schemas.ts`) refuses the whole
request, writes nothing, and leaves the revision unchanged. Validation runs
before the revision check, so an invalid stale request is 400, not 409:

```json
{
  "error": "invalid flag values",
  "issues": [
    {
      "key": "delivery-lease-seconds",
      "path": "",
      "message": "Too small: expected number to be >=60"
    }
  ]
}
```

`path` is a JSON Pointer into the decoded value (`/1`, `/weights/codex`); `""`
names the whole value.

`diff` compares each deployment with its inventory projection and returns
`missing`, `extra`, `drift` (value differs from the declaration), and `invalid`
(`{ key, value, issues }` for a declared variant whose live value fails its
value schema). Invalid live data is reported and never fails the request, so a
value stored before validation existed stays visible until an operator fixes it.

Three read-only management routes serve the [audit trail](#audit). They are
separate from the document, snapshot and evaluate routes, whose shapes runtime
consumers parse strictly and which these routes leave unchanged. They are not
mounted on the evaluation listener. Their response schemas are
`FlagsHistoryResponseSchema`, `FlagsMetadataResponseSchema` and
`FlagsArchiveResponseSchema` in `@shepherdjerred/feature-flags/flags-wire.ts`,
which imports only Zod; the matching tRPC procedures validate their output
with them.

- `GET /v1/deployments/:catalog/:stage/flags/:key/history?before=<id>&limit=<1-100>`
  returns `{ entries, nextBefore, auditStartedAt }`. `entries` are newest
  first, each `{ id, at, action, actor: { kind, id }, revisionAfter, before,
  after }`. `before` and `after` are the stored bodies as written and are not
  re-validated, because an old body may not match today's schema. Pass
  `nextBefore` as `before` for the next page; it is `null` on the last page.
  `limit` defaults to 50. History is kept for retired keys, so it works for a
  key that is no longer live.
- `GET /v1/deployments/:catalog/:stage/metadata` returns `{ deployment,
  auditStartedAt, flags }` with one entry for each live key: the inventory's
  `purpose`, `owner`, `namespace` and `source` when the key is in the inventory,
  `declared` (whether this deployment's inventory projection declares it),
  `createdAt` with its `createdAtBasis`, and `lastChangedAt` / `lastChangedBy`
  from the latest audit row (`null` when nothing was recorded). The
  `createdAtBasis` values are:
  - `recorded`: the latest `create` row, so a re-created key shows its new
    time.
  - `first-declared`: the [legacy date](#legacy-added-dates).
  - `on-or-before`: a legacy date for a key that was already in the
    inventory's first commit.
  - `unknown`: there is no date (`createdAt: null`).
- `GET /v1/archive` returns `{ deployments: [{ id, flags: [{ key, retiredAt,
  retiredBy, final, revision, basis }] }] }`. `recorded` entries are keys whose
  latest audit row is a `retire` and that are not live. `final` is the body
  that was deleted, and `revision` is the document revision the retire
  produced. `declared-retired` entries are keys that `retired-flag-declarations.ts`
  retires from a stored deployment, that are not live, and that have no retire
  row: they were deleted before the audit trail, so `retiredAt`, `retiredBy`,
  `final` and `revision` are `null`.

`GET /v1/usage` is a management route (same auth, not on the evaluation
listener) that says where each flag is read and whether consumers are reading
their deployments. Its schema is `FlagsUsageResponseSchema` in
`@shepherdjerred/feature-flags/flags-wire.ts`:

```json
{
  "since": "2026-11-26T10:00:00.000Z",
  "deployments": [
    {
      "id": "delivery/prod",
      "lastFetchedAt": "2026-11-26T11:55:00.000Z",
      "fetches200": 2,
      "fetches304": 40
    }
  ],
  "evaluations": [
    {
      "deployment": "minecraft/tsmc",
      "key": "the-storm-merchant-enabled",
      "lastEvaluatedAt": "2026-11-26T11:00:00.000Z",
      "count": 3
    }
  ],
  "static": { "version": 1, "flags": { "…": [] }, "unreferenced": [] }
}
```

- `deployments` lists every stored deployment. `lastFetchedAt` is the latest
  snapshot read on the evaluation listener, counted as `fetches200` (a full
  body) or `fetches304` (`If-None-Match` matched; most polls). `null` means no
  consumer fetched it since `since`. Snapshot reads on the primary port are
  tooling (`check-flag-inventory`, operators), so they are not counted.
- `evaluations` has one entry per deployment and key answered by
  `POST /v1/evaluate` (the Java Storm client and the Rust Charts server) or `evaluation.evaluate` on the
  evaluation listener. Only a
  stored deployment's live key is recorded, and the tracker is capped, so
  unauthenticated requests cannot grow it.
- Liveness is in memory: `since` is when the process started, and every
  release or restart resets the counters. "No consumer fetch since"
  after a fresh start means only that none has fetched yet.
- `static` is `src/flag-usage.generated.json`, the committed syntactic index of
  read sites per key (`{ package, file, kind, count }`, with `kind` one of
  `config-flag-name`, `config-derived`, `call-argument`, `array-element`,
  `constant`, `java` or `rust`) and the keys with none. Refresh it with
  `bun run generate-flag-usage`; CI fails on a stale index through
  `bun run check-flag-usage`. The server parses it strictly at startup.

Startup seeds missing deployments from the managed inventory once. Any document
already stored in the database is left alone across restarts. Namespace and
environment pairs that no deployment reads, including unused beta copies, are
reported and not seeded.

## Storage, Prisma migrations, and SQLite cutover

When `FLAGS_DATABASE_URL` or `DATABASE_URL` is set, the server opens
`PostgresFlagsStore` (`src/postgres-store.ts`) against PostgreSQL via Prisma 7
(`@prisma/adapter-pg`). When neither is set (unit tests and local development),
it falls back to the SQLite `FlagStore` on `FLAGS_DATABASE_PATH` (default
`:memory:`).

- **Schema & migrations:** `prisma/schema.prisma` mirrors the four SQLite
  tables (`deployment`, `flag`, `flag_audit`, `store_meta`) column for column,
  keeping epoch-millisecond `BIGINT` audit timestamps and `COLLATE "C"`
  bytewise ordering for deployment IDs and flag keys. Run `bun run generate` to
  regenerate `generated/prisma`, and `bun run migrate:deploy` (run by the
  `prisma-migrate` init container before the server starts) to apply migrations
  under `prisma/migrations/`.
- **One-shot cutover importer:** `src/migration/import-sqlite.ts` copies every
  table from `/var/lib/flags/flags.sqlite` (staging a local temporary copy so
  the source PVC stays mounted `readOnly: true` even in WAL mode) into
  PostgreSQL in a single transaction, advances the `flag_audit` sequence to the
  SQLite high-water mark, and verifies row-by-row table parity plus every
  application read path (`src/migration/verify-sqlite-import.ts`).
  - Rehearsal (without `--cutover`): replaces PostgreSQL rows, prints a JSON
    parity report, and refuses to run once `store_meta.storage_cutover` exists.
  - Cutover (`--cutover`, run by the `sqlite-import` init container after
    `prisma-migrate`): stops on any parity mismatch without writing the marker
    (failing pod start and leaving SQLite untouched). Once verified, it writes
    `store_meta.storage_cutover`; subsequent restarts see the marker and exit
    without writing.
- **Step 2 cleanup gate:** Do not delete the `flags-data` PVC, SQLite fallback,
  or `sqlite-import` init container until production runs on `flags-postgresql`,
  the `storage_cutover` marker and live read/write parity are verified, and a
  scheduled Velero backup of `pgdata-flags-postgresql-0` has succeeded.

## Audit

Every write that changes a flag appends a `flag_audit` row inside the write's
own database transaction. If the write is refused, conflicts or fails, no row is
recorded. Each row holds the time, deployment, key, action, actor, the document
revision after the write, and the before and after bodies.

- `apply` records `create` (no stored body) or `update` for each flag that
  differs from the stored body, compared with `isDeepStrictEqual`. A flag that
  is identical to the stored body gets no row, though the revision still
  advances as before.
- `create-missing` and seeding record one `create` for each key actually
  inserted. The steady state (the startup seed and the two-minute
  `flag-inventory-sync` with nothing missing) writes nothing.
- `retire` records a `retire` row with the deleted body as `before`, before
  the delete. Retire stays a hard delete: the flag row is gone, so the
  inventory sync's re-read and `create-missing` behave as before. The audit
  table has no foreign key to `flag`, so history survives the delete.

Every store writer requires an actor, so an unattributed write does not
typecheck:

- `human`: the verified tailnet login. An `X-Flags-Actor` header is ignored.
- `machine`: the `X-Flags-Actor` header, when it matches
  `^[a-z0-9][a-z0-9._@-]{0,63}$` (for example `check-flag-inventory`).
  Every token holder shares one credential, so the label is advisory: it names
  the caller and does not authenticate it. A missing or malformed label never
  fails the write. The write is recorded as `unknown` and logs a structured
  warning that does not include the header value.
- `system`: `seed`, for the startup inventory seed.

### Legacy SQLite migrations

`src/migrations.ts` holds the numbered, additive SQLite steps (`PRAGMA
user_version`, re-checked under `BEGIN IMMEDIATE`) used when the store runs in
SQLite fallback mode (unit tests) and verified by the cutover importer before
reading a legacy SQLite file. Production PostgreSQL schema changes use Prisma
migrations under `prisma/migrations/` instead.

### Legacy added dates

Keys created before the audit trail have no `create` row.
`src/legacy-flag-dates.json` gives each inventory key the first-parent
committer date of the first `main` commit whose `managed-flag-inventory.json`
declares it. Keys that were already in that file's first commit (`0f6a972c1c`,
2026-08-25) are marked `onOrBefore`, because they were declared earlier
elsewhere. The file is frozen evidence: it was generated once with
`bun run generate-legacy-flag-dates` in `packages/flags` and is never
regenerated in CI. Keys added later get a recorded `create` row instead. It is
Zod-validated when it is imported.

## Checking Review

From the repository root, run
`bunx turbo run test:browser:review --filter=@shepherdjerred/flags` for
the seven Review cases in Chromium. They exercise the result count, filters,
deployment links, accessibility and mobile layout against a local stub.
Main still runs the full affected browser suite.

A client edit rebuilds Flags. Temporal and Toolkit read the server and tRPC
source directly. Their library checks depend on those sources and the Prisma
schema, without depending on the browser bundle.

## Operator

The browser UI is served by this process and uses the shared console look from
`@shepherdjerred/console-ui`. The workspace button at the top of the sidebar is
the app switcher: it lists the other consoles and tools from `ops-model`'s
`CONSOLE_LINKS` and opens them in the same tab; the search button beside it
opens the ⌘K palette. Below them a Views group links Overview, Compare, Drift
(with the total drifted-item count) and Archived (with the retired-flag count),
then the sidebar lists real deployments
with their flag counts: prod-only catalogs are one row, and Scout and Karma are
grouped with Beta and Prod rows. Below 900px the sidebar is replaced by the
shared top bar: the app switcher, a search button and a menu whose drawer lists
the same views and deployments.

Every page is the console-ui page: a `HeaderBar`, a `FigureStrip`, then
`Section`s with `.ui-table` lists, in the shell's inset panel. A deployment's
header names the catalog and stage, shows its revision and when a consumer last
fetched it (a `RelativeTime`; see [Where a flag is read](#where-a-flag-is-read)),
a drift status linking to its section of the drift page, and "Compare with
Beta/Prod" when the catalog has both stages. The figure strip counts its flags
by state. The flag table lists each flag's key with its inventory description
as a muted, truncated second line, its state (an On, Off or Targeted
`StatusGlyph`, or the variant string) and its type. The search field filters
flags by key or description as you type and writes the filter to the `?q=`
query once typing pauses (replacing the history entry), so it survives
choosing a flag; the compare page's filter works the same way. Choosing a flag
opens its editor beside the table,
with its kind, revision and inventory facts in a `DescriptionList`, and its
review dialog is the shared `Dialog`.

Navigation is client-side (TanStack Router, code-based routes in
`src/client/router.tsx` with Zod-validated search): the sidebar, the drawer,
flag rows and the "All flags" link change the URL without reloading the page,
and choosing another flag in the same deployment keeps the page mounted and
reuses the loaded document. Data comes from the tRPC management API through
TanStack Query (`@trpc/tanstack-react-query`). While another deployment loads, the previous table stays on screen,
dimmed and `aria-busy`, under the new deployment's header. The tab title names
the open flag and deployment, e.g. `dares_enabled · scout/prod · Flags`.

The views:

- **Overview** (`/`): totals and one table, grouped by catalog, with each
  stage's flag count, revision, drift and when a consumer last fetched it.
- **Compare** (`/compare?left=<catalog/stage>&right=<catalog/stage>`): two
  deployments' documents, every key classified as differs, only-left,
  only-right or identical (`sameFlag`). The Show toggle adds identical rows
  (`?same=1`), `?q=` filters keys, and `?key=` opens a side-by-side JSON diff
  with links to the flag's editor on either side. With only `left`, its
  catalog's other stage is the default partner.
- **Drift** (`/drift`): the `diff` procedure as totals and one
  section per drifted deployment, worst first: invalid values with their schema
  issues, declared-versus-live diffs, missing and extra keys, each with the
  documented remediation command. `/drift#<catalog/stage>` scrolls to one
  deployment. A deployment missing from the report fails the request, so the
  page shows the error rather than a partial result.
- **Archived** (`/archive`): the `archive` procedure as one section per deployment
  listing each retired key with when and by whom it was retired, its revision
  and its final value (a variant's value, or the boolean flag as JSON). A key
  with basis `declared-retired` was deleted before the audit trail and reads
  "Retired before audit; final value not recorded". Each row's History button
  opens the key's timeline inline, because the history endpoint still serves a
  key that is no longer live. The page is read-only: to restore a key,
  re-declare it in `managed-flag-inventory.json` and remove it from
  `retired-flag-declarations.ts`; the inventory sync re-creates it, then
  restore an old value from its history in the editor.
- **⌘K palette** (console-ui's `CommandPalette`): views, deployments, and flags
  across every deployment, every one of them searchable, plus the shared console
  switcher and theme command. It loads each document under `useDocument`'s query
  key, so documents are shared with the pages.

The deployment list and the drift report refresh when a document arrives at a
revision the list does not show, e.g. after a save.

### Editing modes

The editor has a Form / JSON toggle over one draft. Switching modes never loses
an edit: the JSON text is rebuilt from the draft only when the form changed it,
so text that does not parse yet is still there when you switch back.

- **Form** shows typed controls on the shared `Field`, `Switch`, `Select` and
  `Textarea`: a boolean flag's default and segments; a variant's stored string
  in a number field (`number` encoding), a wrapping text area (`json`
  encoding), or a text field (`string` encoding).
- **JSON** edits in Monaco. A boolean flag is edited as its whole object, with
  `type` and `key` fixed by the schema. A `json`-encoded variant is edited as
  its decoded value, pretty-printed (an array, not a one-line string), and
  saved compactly with object defaults filled in. `number` and `string`
  variants are edited as a JSON number or string literal.

Categorical variants are picked rather than typed. A key whose registry schema
is an `enum` or `const` gets a closed select. A model-id key (tagged
`x-model-route` by `modelIdFor` in the registry) gets a select of the
`@shepherdjerred/llm-models` catalog models its consumer can route — current,
then preview, then deprecated, never `pricingOnly` — plus "Custom…", which
reveals a text field for a model the catalog does not list yet. A stored value
outside the list opens on Custom. A warning shows when the value is not in the
catalog, lacks the route the consumer needs, or is deprecated; the registry
still accepts any well-formed model id, so the warning never blocks a save.
JSON mode offers the same catalog models as completions.

`json`-encoded variants open in JSON mode; everything else opens in Form mode.
A variant whose key is not in the value registry is shown as plain text with a
notice that the server rejects writes to unmanaged keys.

Monaco is bundled locally with only its JSON language and loads, with its two
workers, the first time an editor or diff is shown. The flag table never loads
it. Its colours and monospace font come from the `console-ui` tokens of the
current theme.

### Validation

JSON mode validates as you type against a JSON Schema. For variants this is
`flag-value-schemas.generated.json` from `@shepherdjerred/feature-flags`. For
boolean flags it is the flag schema (`src/schema.ts`). Schema errors show as
squiggles with hover messages. The draft is also checked against the registry's
Zod schema, the same check the server runs. Its issues are listed under the
editor by JSON Pointer path. Review stays disabled while the JSON does not parse
or the value fails the registry. If the server still refuses a save with
`400 invalid flag values`, its issues are listed the same way until the draft
changes.

### Saving

"Review save" opens a dialog with a read-only Monaco diff of the stored value
against the draft: side by side when there is room, inline when narrow.
`json`-encoded variants are diffed as their decoded values. Save writes that
revision. A conflicting write is left unchanged: a warning above the form diffs
their flag against the draft, with a button to load theirs. A save or a
conflict refetches the flag's history and the deployment's metadata.

### Description, dates and history

The editor reads the deployment's `deployments.metadata` (the `metadata` route's
shape, `FlagsMetadataResponseSchema`). The description is the inventory's `purpose`,
with `owner`, `namespace` and `source` as chips; it is read-only and is changed
in `managed-flag-inventory.json`. A key the deployment's inventory projection
does not declare says "Not declared in the inventory". Under it:

- **Added**: a recorded `create` shows its exact time; a legacy date reads
  "first declared ⟨date⟩" or "on or before ⟨date⟩" (see Legacy added dates); a
  key with neither reads "Added before audit (⟨audit start⟩)".
- **Last changed** ⟨relative time⟩ **by** ⟨actor⟩, when a change is recorded.
  An actor is shown by its id: a human's login, a machine's advisory label
  (`toolkit`, `temporal-flag-inventory-sync`, `unknown`) or `seed`.

Times are UTC. The History section lists the key's `flags.history` newest
first, 20 at a time, with "Load older" following `nextBefore`. Each entry shows its action,
actor, time and revision and expands to a side-by-side diff of its before and
after bodies. With no rows it reads "No recorded changes since ⟨audit start⟩".

"Restore this version" on a create or update loads its `after` body into the
editor's draft; nothing is written until you review and save it as usual. The
save sends the editor's current `expectedRevision`, never the entry's, so a
concurrent write still conflicts and a value the server refuses still shows
its issues. Restore is disabled, with the reason beside it, when the body does
not parse as a flag today, has another key or type than the stored flag, fails
the value registry, or equals the stored value. A retire has no restore.

### Where a flag is read

The editor's Read by section and every liveness line read the `usage`
procedure (the `/v1/usage` shape, `FlagsUsageResponseSchema`), re-read every
minute while a page is open.

- **Read by** lists the key's read sites from the static index, grouped by
  package, each file linked to `main` on GitHub with its kind
  (`call-argument`, `config-flag-name`, … and `×n` for repeats). A key with no
  entry reads "No static reference found": the index is syntactic and line-free,
  so a key read through an accessor or a computed name can be missing from it,
  and absence is never shown as "unused". After adding or moving a read, run
  `bun run generate-flag-usage`.
- A key the Java Storm client reads (`java` kind) also shows "Last evaluated by
  the Java client ⟨relative time⟩", or "No Java client evaluation since ⟨server
  start⟩".
- A deployment heading and its overview row say "Last fetched ⟨relative time⟩"
  (hover for the time and 200/304 counts) or "No consumer fetch since ⟨server
  start⟩". Only evaluation-listener snapshot reads count, and the counters reset
  on every restart, so read "none since" shortly after a release as "not yet".

`toolkit flags` is the command surface. See `packages/toolkit/README.md`.
