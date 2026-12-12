# `@shepherdjerred/analytics`

First-party product and web analytics service and ops console for the homelab.

## Architecture

Layered clean architecture enforced by `architecture.config.ts` and `check-architecture`:

- `src/shared/` — Zod wire contracts, dashboard catalog, and type-only tRPC router export (`#shared/trpc-contract.ts`).
- `src/domain/` — Pure bot filtering, UA parsing, GeoIP extraction, event normalization, rate limiting, and read-only SQL validation.
- `src/infrastructure/` — PostgreSQL (Prisma) and in-memory repositories, dashboard builders, Prometheus metrics, fixture seeding, and PostHog backfill importer.
- `src/server/` — Dual-listener Hono/Bun servers:
  - **Admin / Console (`PORT`, default `7460`)**: Tailnet-authenticated SPA, tRPC API (`/trpc`), Prometheus `/metrics`, `/healthz` + `/readyz`, and bearer-authenticated internal endpoints (`/api/v1/internal/pinterest-sync`, `/api/v1/internal/maintenance`).
  - **Public Ingest (`ANALYTICS_INGEST_PORT`, default `7461`)**: Publicly reachable ingest endpoints (`/v1/capture`, PostHog-compatible `/batch/` and `/capture/`, and the tracker bundle `/t.js`).
- `src/client/` — React 19 SPA on `@shepherdjerred/console-ui`, TanStack Router (code-based, Zod-validated search params), TanStack Query + tRPC, TanStack Table, and `uPlot`. Imports `#shared/*` only.

### Console Routes

| Route                      | Purpose                                                                                                                           |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `/`                        | Traffic overview, KPI strip, daily pageviews/events chart, 14-site Web Vitals table, top pages/referrers, and product funnels     |
| `/dashboards/$dashboardId` | Built-in dashboards (`website-metrics`, `paid-acquisition`, `scout-growth`, `scout-features`, `storm-product`, `streambot-usage`) |
| `/explore`                 | Interactive Trends, Funnel, and Cohort Retention builder                                                                          |
| `/friction`                | Rageclick and dead-click hotspots, slow Web Vitals routes, and low scroll-depth pages                                             |
| `/sessions/$sessionId`     | Chronological session event timeline with offsets, dwell, scroll depth, vitals, and JSON properties                               |
| `/events`                  | Live event stream with site/event/guild/distinct-ID filters, 10s auto-refresh, and expandable properties                          |
| `/sql`                     | Sandboxed read-only PostgreSQL SQL explorer (`SELECT` / `WITH`) with starter presets and CSV/JSON export                          |

## Bootstrap Environment Variables

Environment variables are strictly for credentials and bootstrap (`src/infrastructure/config.ts`):

| Variable                        | Default                                 | Description                                                          |
| ------------------------------- | --------------------------------------- | -------------------------------------------------------------------- |
| `DATABASE_URL`                  | —                                       | PostgreSQL connection URL (starts memory-unready if omitted in prod) |
| `HOST`                          | `0.0.0.0`                               | Bind address                                                         |
| `PORT`                          | `7460`                                  | Admin / tRPC / SPA listener port                                     |
| `ANALYTICS_INGEST_PORT`         | —                                       | Optional public ingest listener port (conventionally `7461`)         |
| `ANALYTICS_INTERNAL_TOKEN`      | —                                       | Bearer token for `/api/v1/internal/*` Temporal jobs                  |
| `ANALYTICS_INGEST_TOKEN`        | —                                       | Shared write token fallback for seeded sites                         |
| `ANALYTICS_SITES_CONFIG_PATH`   | `config/analytics-sites.json`           | Site catalog JSON path                                               |
| `ANALYTICS_TRACKER_BUNDLE_PATH` | `../analytics-client/dist/t.js`         | Browser tracker script served by ingest                              |
| `ANALYTICS_DAILY_ROW_LIMIT`     | `250000`                                | Daily ingest rate-limit cap                                          |
| `PUBLIC_INGEST_ORIGIN`          | `https://t.sjer.red`                    | Public ingest origin                                                 |
| `CONSOLE_PUBLIC_ORIGIN`         | `https://analytics.tailnet-1a49.ts.net` | Tailnet console origin                                               |
| `ENVIRONMENT`                   | `production`                            | Runtime environment (`production`, `beta`, `development`, `test`)    |

## tRPC Procedures

Exposed at `/trpc` on the admin listener (`src/server/router.ts`):

- `overview` — Windowed traffic totals, daily buckets, per-site vitals/traffic, top pages, and top referrers
- `opsFacet` — Ops summary facet (`PostHogFacetSchema`) consumed by Hub and Overview funnels
- `dashboardList` / `dashboard` — Built-in dashboard metadata and computed tiles (`stat`, `trend`, `funnel`, `retention`, `table`)
- `trends` / `funnel` / `retention` / `schema` — Interactive explorer queries and event catalog
- `friction` — Top `$rageclick` / `$dead_click` hotspots with affected sessions
- `sessionTimeline` — Full chronological event stream and context for one `sessionId`
- `liveEvents` — Filtered recent events with cursor pagination
- `pinterestAttribution` — Pinterest-tagged production traffic and observed actions. Check `trafficAvailable` before interpreting traffic and `installAttributionAvailable` before interpreting install counts; unavailable numeric values are compatibility placeholders. Historical ad fields remain for existing clients; they are not a maintained feed and can be stale. `siteKey` filters traffic and observed install events, while the legacy ad scope is reported separately. `observedScoutPinterestInstalls` counts versioned events that claim to be Scout Pinterest installs. Public ingestion does not authenticate these properties, so counts are self-reported and unverified. Coverage is incomplete and cannot establish historical totals or CPI. The field is null when a campaign is selected or the server does not support it.
- `sites` — Public site registry (omits write tokens)
- `sql` (mutation) — Read-only sandboxed PostgreSQL query execution

## Local Development (`--fixture` Mode)

Run the admin server with an in-memory seeded fixture repository (no PostgreSQL required) alongside Vite HMR:

```bash
bun --cwd packages/analytics run dev -- --fixture
```

Add `--no-vite` (or `ANALYTICS_NO_VITE=1`) to run only the API server on `http://127.0.0.1:7460`, or set `ANALYTICS_INGEST_PORT=7461` to enable the ingest listener locally.

## PostHog Historical Import

Backfill historical events and Pinterest metrics from PostHog into PostgreSQL via HogQL:

```bash
toolkit run --env POSTHOG_CLI_API_KEY -- sh -c '
  export POSTHOG_PERSONAL_API_KEY="$POSTHOG_CLI_API_KEY"
  exec bun --cwd packages/analytics run import:posthog -- --days 90 --dry-run
'
```

Omit `--dry-run` to write directly into PostgreSQL.

### Compare a completed PostHog export

The catch-up preflight reads a completed uncompressed or gzip JSON Lines events
export (brotli is unsupported) and compares
its normalized events with analytics in a read-only database transaction. It
downloads every file listed by the authenticated export-status endpoint and
reports aggregate classifications with a unique execution ID, start time,
project, run ID, interval, and content snapshot digest; it does not import
records. The digest identifies the downloaded bytes and is not proof of their
scope or authenticity. Provide
`DATABASE_URL` through the existing credential wrapper, then run:

```bash
toolkit run --env POSTHOG_CLI_API_KEY -- bun run --cwd packages/analytics catchup:posthog \
  --run-id "$POSTHOG_EXPORT_RUN_ID" \
  --start 2026-12-06T00:00:00Z --end 2026-12-07T00:00:00Z
```

The bounds are whole-second UTC timestamps defining the export's ingestion
interval, at most one week; client event
timestamps may be outside it. The status endpoint does not return the original
model, filters, or interval, so the preflight verifies them against PostHog's
authenticated export system metadata and fails if the model, filters, source,
interval, or count do not match. `scopeVerified` establishes that metadata
match; `sourceCompletenessVerified` remains `false`. The preflight does not
prove that late-arriving events have stopped or that current identities and
historical person properties match. No production import is provided by this
command.

To create an unfiltered events export and compare it in the same process, replace
`--run-id "$POSTHOG_EXPORT_RUN_ID"` with `--create`. This creates a billable
PostHog export, prints its run ID, waits up to 15 minutes for completion, and then
performs the same read-only comparison. `requestControlled: true` records that
this process sent the unfiltered request. If creation fails or its
outcome is uncertain, inspect PostHog before retrying: a run may already exist.
The comparison does not establish that the source has stopped receiving late
events or authorize any database writes.
