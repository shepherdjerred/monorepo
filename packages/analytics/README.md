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
- `pinterestAttribution` — Pinterest Ads spend, clicks, landing sessions, and guild install CPA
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
DATABASE_URL=... POSTHOG_API_KEY=... bun --cwd packages/analytics run import:posthog -- --days 90 --dry-run
```

Omit `--dry-run` to write directly into PostgreSQL.

### Preserve Pinterest warehouse history

The historical source archive is separate from the native Pinterest reporting
tables. It records nullable source values using HogQL's textual conversion,
alongside source column names and `toTypeName` results, counts and digests.
It captures both campaign-day rows for the requested half-open date window and
the campaign dimensions observed at capture time. Text conversion and source
types preserve nulls and source representations; they are not a byte-for-byte
raw export. This archive does not project values into dashboard metrics or
replace the native sync.

```bash
toolkit run --env POSTHOG_CLI_API_KEY -- bun run --cwd packages/analytics archive:pinterest-history \
  --start 2026-05-01 --end 2026-12-12
```

The command defaults to two read-only observations of each source dataset.
Matching counts, schema types and digests detect changes between observations;
PostHog does not provide a transactional snapshot here, and the observations
of the two datasets are not simultaneous. They do not prove that no changes or
late arrivals occurred. After deploying the schema and independently
checking the source window, provide `DATABASE_URL` through the existing
credential path and pass `--apply` to insert the manifest and rows atomically.
The command verifies stored rows before committing; repeating the same archive
does not rewrite it. Do not destroy the source until its completeness and the
stored archive have been independently verified.
