# @shepherdjerred/errors

First-party error tracking service for the homelab monorepo, replacing Bugsink while remaining drop-in compatible with Sentry SDK v10/v11 envelope transport (`@sentry/bun`, `@sentry/browser`, `sentry-sdk`, and Rust Sentry clients).

## Architecture

The package enforces strict five-layer module boundaries via `@shepherdjerred/architecture`:

- `src/shared/contract.ts` — Zod wire schemas, constants, and DSN builder shared by server, client, and workspace consumers (`@shepherdjerred/errors/contract`).
- `src/domain/` — Pure, deterministic envelope decompression/parsing, SHA-256 fingerprinting, LLM-ready Markdown stacktrace rendering, issue lifecycle state transitions, and token-bucket rate limiting.
- `src/infrastructure/` — Prisma PostgreSQL 18 and in-memory repositories, canonical project seeds, `@shepherdjerred/mail` transactional email outbox, Tracker `AI` tRPC issue client, feature-flag configuration, and Prometheus/OpenTelemetry telemetry.
- `src/server/` — Dual-listener Hono HTTP apps:
  - `ingest-app.ts` (`ERRORS_INGEST_PORT`, e.g. `7371`): exposes **only** `GET /healthz` and `OPTIONS`/`POST /api/:projectId/envelope(/)` for public Cloudflare Tunnel and in-cluster SDK traffic; returns `404` JSON on all other paths.
  - `admin-app.ts` (`PORT`, default `7370`): the console listener on the shared server kit (`@shepherdjerred/console-server`): health, `/metrics`, request logs, tracing, identity, the tRPC router (`trpc-router.ts`) at `/trpc`, the client build, the `/api/v1/*` REST routes (`admin-routes.ts`), and legacy Bugsink `301` URL redirects. Both API surfaces share `admin-operations.ts`.
- `src/client/` — React 19 SPA on `@shepherdjerred/console-ui`, routed by TanStack Router (code-based routes; every search parameter validated with Zod) and reading through tRPC with TanStack Query (`@shepherdjerred/console-client`).

## What an event page shows

An event keeps its whole payload. The console and `toolkit errors` show its
tags, contexts, request, operation and cause chain, from the thrown error down
to the root cause. `src/domain/event-context.ts` adds links, each only when the
event has the data for it:

| Link         | Needs                                                                            |
| ------------ | -------------------------------------------------------------------------------- |
| Trace        | `contexts.trace.trace_id` from OpenTelemetry (not a trace Sentry's SDK made up)  |
| Logs         | A project whose service has a namespace; narrowed to `server_name` when a pod    |
| Temporal run | The `workflowId` tag; `runId` and `temporalNamespace` make it exact              |
| Release      | A version with a commit, or a CI release number, which opens the pipeline's page |

Each issue keeps its 200 newest events unless its project sets another limit.

## How events are grouped

`src/domain/fingerprint.ts` picks an event's issue:

1. An SDK `fingerprint` wins.
2. An event with a stack groups by exception type and in-app frames.
3. Any other event groups by exception type, operation (the `operation`,
   `activity`, `activityType` or `component` tag) and message pattern.
   `message-pattern.ts` removes times, URLs, quoted names, IDs and numbers.

Rule 3 once used only the type and a narrower pattern. Ingest still looks
for an issue under that older hash first, and adds the current one to it, so
existing issues keep their events, state and mute.

## Ingest limits

A request that carries a valid key in `X-Sentry-Auth` or `sentry_key` spends its
project's allowance: 120 events, refilled at 2 a second, and per address 60, at
1 a second. Any other request first takes an attempt from a separate gate (60 per
address at 1 a second, 300 in all at 10 a second) before its body is read. The
attempt comes back when the envelope's DSN proves the key.

## Alerts about Errors

Errors cannot store its own failures, so Prometheus alerts on them. The rules
are in homelab's `monitoring/rules/errors.ts`:

- `ErrorsEventSpike`: a project stored over 100 events in an hour, and over five
  times its hourly average for the day before.
- `ErrorsRequestsFailing`: any ingest or console request got a server error.
- `ErrorsEventsRefused`: over ten requests in an hour were rate limited, malformed
  or sent while ingest was off.

`errors_issue_changes_total{project,change}` counts new and regressed issues. No
rule uses it, because each new issue and regression already sends its own email.

## Startup check-ins and synthetic test errors

Hosted processes prove they booted with error reporting wired by posting a
startup check-in keyed by `(projectId, component, release, environment)`:

- `POST /api/:projectId/check-ins` (ingest and console listeners, authenticated
  with the project's DSN public key via `X-Sentry-Auth`, `Authorization`, or
  `sentry_key`): records `{ component, release, environment }` and updates
  `checkedInAt` on repeat boots.
- `POST /api/v1/check-ins` (console listener, machine-token or Tailscale auth)
  and `GET /api/v1/check-ins?project=&component=&release=&environment=`:
  record or query check-ins. Delivery queries this endpoint after a release and
  warns when a check-in is missing, always failing open if Errors is
  unreachable.

To verify the full scrubber and ingest pipeline without polluting real issues
or sending alert mail, send an envelope tagged with `errors_self_test: "true"`
(or `self_test: "true"`). Ingest inspects the arriving fields (exception,
message, release, environment, component, trace ID, stacktrace, and tag keys),
stores a proof row queryable at `GET /api/v1/self-tests`, and returns
`{ id, syntheticTest: true, verified: true, verification }` without creating an
issue, event, or alert outbox entry.

## Source maps by release

Upload Source Map v3 files keyed by `(project, release, fileUrl)` so minified
browser stack frames resolve to original sources, line/column numbers, symbol
names, and `sourcesContent` context lines:

- `POST /api/v1/source-maps` (console listener, machine-token or Tailscale
  auth): accepts `{ project, release, fileUrl, map }` up to 10 MiB (`413` if
  larger, `400` if not valid Source Map v3 JSON).
- `GET /api/v1/source-maps?project=&release=`: lists uploaded source map
  metadata.

Matching source maps are applied both at ingest time (when rendering
`stacktraceMd` for stored events and alerts) and at read time (when viewing
events via `/api/v1/events/:id` or `/stacktrace`, so source maps uploaded after
an event still symbolicate it).

## Bootstrap Environment Variables

| Variable                      | Default                                         | Description                                                                       |
| ----------------------------- | ----------------------------------------------- | --------------------------------------------------------------------------------- |
| `DATABASE_URL`                | _(required)_                                    | PostgreSQL connection URL                                                         |
| `HOST`                        | `0.0.0.0`                                       | Listener bind address                                                             |
| `PORT`                        | `7370`                                          | Tailscale console + `/api/v1/*` listener port                                     |
| `ERRORS_INGEST_PORT`          | _(unset)_                                       | Optional dedicated public/cluster ingest-only listener port (e.g. `7371`)         |
| `PUBLIC_INGEST_ORIGIN`        | `https://logging.sjer.red`                      | Public DSN origin                                                                 |
| `CONSOLE_PUBLIC_ORIGIN`       | `https://errors.tailnet-1a49.ts.net`            | Tailnet console origin used in alert links and ops summaries                      |
| `ERRORS_MACHINE_TOKEN`        | _(unset)_                                       | Optional Bearer token for machine mutations when `Tailscale-User-Login` is absent |
| `TRACKER_API_URL`             | `http://tracker.tracker.svc.cluster.local:7351` | Tracker tRPC base URL                                                             |
| `TRACKER_PUBLIC_URL`          | `https://tracker.tailnet-1a49.ts.net`           | Tracker browser URL                                                               |
| `MAIL_API_URL`                | _(unset)_                                       | `@shepherdjerred/mail` HTTP API base URL                                          |
| `MAIL_API_TOKEN`              | _(unset)_                                       | `@shepherdjerred/mail` Bearer API token                                           |
| `MAIL_FROM`                   | `Errors <errors@sjer.red>`                      | Sender mailbox                                                                    |
| `MAIL_TO`                     | `alerts@sjer.red`                               | Alert recipient address                                                           |
| `FEATURE_FLAGS_MODE`          | _(required by flags client)_                    | `flags`, `static`, or `disabled`                                                  |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | _(unset)_                                       | Optional OpenTelemetry OTLP HTTP collector endpoint                               |
| `ENVIRONMENT`                 | `production`                                    | `production`, `beta`, `development`, or `test`                                    |

## Feature Flags

Runtime behavior is controlled through `@shepherdjerred/feature-flags` (`managed-flag-inventory.json`):

- `errors-ingest-enabled` — Accept Sentry SDK envelopes on the ingest endpoint.
- `errors-email-notifications-enabled` — Dispatch transactional outbox emails via `@shepherdjerred/mail` for new issues and regressions.
- `errors-tracker-creation-enabled` — Allow creating and linking Tracker `AI` issues from error issues.
- `errors-telemetry-enabled` — Enable OpenTelemetry request tracing on startup.

## HTTP Endpoints

### Ingest Listener (`ingest-app.ts`)

- `GET /healthz`
- `OPTIONS /api/:projectId/envelope` & `OPTIONS /api/:projectId/envelope/`
- `POST /api/:projectId/envelope` & `POST /api/:projectId/envelope/`
- `OPTIONS /api/:projectId/check-ins` & `OPTIONS /api/:projectId/check-ins/`
- `POST /api/:projectId/check-ins` & `POST /api/:projectId/check-ins/`

### Console Listener (`admin-app.ts`)

- `GET /healthz`, `GET /readyz`, `GET /metrics`
- `/trpc`: the admin API as tRPC. The browser and `toolkit errors` use it;
  `@shepherdjerred/errors/trpc-contract` exports the router type for typed
  callers (`createConsoleClient<AppRouter>` from
  `@shepherdjerred/console-server/caller`).

  | Router     | Procedures                                                                       |
  | ---------- | -------------------------------------------------------------------------------- |
  | `overview` | `get`                                                                            |
  | `ops`      | `summary`                                                                        |
  | `projects` | `list`, `get`, `create`\*, `update`\*                                            |
  | `issues`   | `list`, `get`, `events`, `updateState`\*, `bulkUpdate`\*, `createTrackerIssue`\* |
  | `events`   | `get`, `stacktrace`                                                              |
  | `releases` | `list`, `create`\*                                                               |

  \* Mutations follow the REST rule: open when `ERRORS_MACHINE_TOKEN` is unset,
  otherwise a Tailscale viewer or a bearer holding that token.

- `/api/v1/*` REST, served beside tRPC until its callers have moved:
  - `GET /api/v1/overview`, `GET /api/v1/ops-summary`
  - `GET /api/v1/projects`, `POST /api/v1/projects`, `GET /api/v1/projects/:idOrSlug`, `PATCH /api/v1/projects/:idOrSlug`
  - `GET /api/v1/issues`, `POST /api/v1/issues/bulk-update`, `GET /api/v1/issues/:id`, `PATCH /api/v1/issues/:id`
  - `POST /api/v1/issues/:id/tracker-issue`
  - `GET /api/v1/issues/:id/events`
  - `GET /api/v1/events/:id`, `GET /api/v1/events/:id/stacktrace` (`text/markdown` or `?format=json`)
  - `GET /api/v1/releases`, `POST /api/v1/releases`
  - `GET /api/v1/check-ins`, `POST /api/v1/check-ins`
  - `GET /api/v1/self-tests`
  - `GET /api/v1/source-maps`, `POST /api/v1/source-maps`
- `OPTIONS`/`POST /api/:projectId/envelope(/)` and `/api/:projectId/check-ins(/)` (same handlers as the ingest listener)
- Legacy Bugsink redirects: `GET /issues/issue/:uuid(/*)` -> `301 /issues/:uuid`, `GET /issues/:projectId(/)` -> `301 /projects/:slug`

### REST callers left

The browser and `toolkit errors` call tRPC only. The one first-party REST
caller left is the Temporal ops collector (`@shepherdjerred/ops-clients`
`BugsinkClient`), which reads `GET /api/v1/projects` and `GET /api/v1/issues`.
Every other `/api/v1/*` route above has no first-party caller once the
toolkit builds in use (workstations and the Temporal infra worker's bundled
toolkit) are on this version. Delete a REST route only when
`errors_http_request_duration_seconds_count{route="…"}` has stayed at zero
across a full release of every caller (serve both, move callers, then delete).

## Local Development

Toolkit imports the Errors contracts through the Turbo `build:library` task.
It follows the shared sources and Prisma schema. Edits confined to the image
recipe or the Vite client still invalidate the Errors build and its own checks.
Keep new contract inputs on the library path.

```bash
# Run standalone with seeded in-memory fixture data + Vite HMR:
bun run dev -- --fixture

# Or against a real database (the dev server refuses to start with neither):
DATABASE_URL=postgresql://... bun run dev
```

The production entry point (`bun src/index.ts`) always requires
`DATABASE_URL` and exits with an error without it; only `dev.ts --fixture`
builds the in-memory repository.
