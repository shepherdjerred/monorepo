# `@shepherdjerred/analytics`

First-party product and web analytics service and ops console for the homelab.

## Architecture

Layered clean architecture enforced by `architecture.config.ts` and `check-architecture`:

- `src/shared/` — Zod wire contracts, dashboard catalog, and type-only tRPC router export (`#shared/trpc-contract.ts`).
- `src/domain/` — Pure bot filtering, UA parsing, GeoIP extraction, event normalization, rate limiting, and read-only SQL validation.
- `src/infrastructure/` — PostgreSQL (Prisma) and in-memory repositories, dashboard builders, Prometheus metrics, and fixture seeding.
- `src/server/` — Dual-listener Hono/Bun servers:
  - **Admin / Console (`PORT`, default `7460`)**: Tailnet-authenticated SPA, tRPC API (`/trpc`), Prometheus `/metrics`, `/healthz` + `/readyz`, and bearer-authenticated internal endpoints (`/api/v1/internal/pinterest-sync`, `/api/v1/internal/maintenance`, `/api/v1/internal/retention`, `/api/v1/internal/storm-discord-invites`, and the Discord archive routes below). It also accepts [console telemetry](#console-telemetry).
  - **Public Ingest (`ANALYTICS_INGEST_PORT`, default `7461`)**: Publicly reachable ingest endpoints (`/v1/capture` and the tracker bundle `/t.js`).
- `src/client/` — React 19 SPA on `@shepherdjerred/console-ui`, TanStack Router (code-based, Zod-validated search params), TanStack Query + tRPC, TanStack Table, and `uPlot`. Imports `#shared/*` only.

### Storm acquisition totals

The public ingest endpoint `GET /storm/landing-days` returns daily page views
and successful server address copies for the most recent 90 Pacific calendar
days, including today. Days without either event are absent. The endpoint
shares one five-minute cache across all requests and accepts no filters.

It counts production web traffic to the Storm portal home, join page and
campaign landing and about pages. Address events with no path must come from
the dedicated portal or carry the Storm page key on the landing site. Port
copies are excluded. Counts measure events. The query reads no player or
browser identifiers and does not attribute game joins to web visitors.

### Console Routes

| Route                      | Purpose                                                                                                                                              |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/`                        | Traffic overview, KPI strip, daily pageviews/events chart, per-site Web Vitals table, top pages/referrers, and product funnels                       |
| `/dashboards/$dashboardId` | Built-in dashboards (`website-metrics`, `paid-acquisition`, `scout-growth`, `scout-features`, `storm-product`, `streambot-usage`, `console-latency`) |
| `/explore`                 | Interactive Trends, Funnel, and Cohort Retention builder                                                                                             |
| `/friction`                | Rageclick and dead-click hotspots, slow Web Vitals routes, and low scroll-depth pages                                                                |
| `/sessions/$sessionId`     | Chronological session event timeline with offsets, dwell, scroll depth, vitals, and JSON properties                                                  |
| `/events`                  | Live event stream with site/event/guild/distinct-ID filters, 10s auto-refresh, and expandable properties                                             |
| `/sql`                     | Sandboxed read-only PostgreSQL SQL explorer (`SELECT` / `WITH`) with starter presets and CSV/JSON export                                             |

## Bootstrap Environment Variables

Environment variables are strictly for credentials and bootstrap (`src/infrastructure/config.ts`):

| Variable                        | Default                                 | Description                                                         |
| ------------------------------- | --------------------------------------- | ------------------------------------------------------------------- |
| `DATABASE_URL`                  | —                                       | PostgreSQL connection URL (required; startup exits without it)      |
| `HOST`                          | `0.0.0.0`                               | Bind address                                                        |
| `PORT`                          | `7460`                                  | Admin / tRPC / SPA listener port                                    |
| `ANALYTICS_INGEST_PORT`         | —                                       | Optional public ingest listener port (conventionally `7461`)        |
| `ANALYTICS_INTERNAL_TOKEN`      | —                                       | Bearer token for `/api/v1/internal/*` Temporal jobs                 |
| `ANALYTICS_INGEST_TOKEN`        | —                                       | Shared write token fallback for seeded sites                        |
| `ANALYTICS_SITES_CONFIG_PATH`   | `config/analytics-sites.json`           | Site catalog JSON path                                              |
| `ANALYTICS_TRACKER_BUNDLE_PATH` | `../analytics-client/dist/t.js`         | Browser tracker script served by ingest                             |
| `PUBLIC_INGEST_ORIGIN`          | `https://t.sjer.red`                    | Public ingest origin                                                |
| `CONSOLE_PUBLIC_ORIGIN`         | `https://analytics.tailnet-1a49.ts.net` | Tailnet console origin                                              |
| `FEATURE_FLAGS_MODE`            | —                                       | Optional feature-flag mode (`flags` in prod with `analytics/prod`)  |
| `OTEL_EXPORTER_OTLP_ENDPOINT`   | —                                       | Optional OTLP HTTP endpoint (auto-initialized via `console-server`) |
| `ERRORS_DSN`                    | —                                       | Optional first-party Errors ingest DSN                              |
| `ENVIRONMENT`                   | `production`                            | Runtime environment (`production`, `beta`, `development`, `test`)   |

Operational behavior (including `analytics-ingest-enabled`,
`analytics-console-capture-enabled`,
`analytics-sql-explorer-enabled`, and `analytics-daily-row-limit`) comes from
`@shepherdjerred/config` and the `analytics/prod` Flags deployment over tRPC
(`FLAGS_TRANSPORT=trpc`).

## Console Telemetry

Operator consoles report how long their pages and API calls take to
`POST /api/v1/console-telemetry` on the **admin** listener. Two events are
accepted: `console_route_view` and `console_api_slow` (500 ms or more). The
schemas are in `src/shared/console-telemetry.ts`. The list of consoles, routes and
procedures is in `packages/ops-model/src/surfaces/console-telemetry-catalog.ts`, and each
console tests its own entry.

- **Tailnet only.** The public listener does not serve the route, and the
  NetworkPolicy lets the Cloudflare tunnel reach only the public listener.
- **Separate storage.** Rows go to `console_telemetry`, not `events`, so public
  traffic cannot write them and they do not count as site traffic. The random
  `client_id` is per browser and console, is reset by clearing site data, and
  has no link to `persons`.
- **Never collected:** page URLs, IDs, query strings, search or issue text, error
  messages, tokens, IP addresses, or who is signed in. Unexpected fields are
  refused, and a route or procedure outside the list is stored as `unknown`.
- **Checked one at a time:** a bad event is dropped and the rest of its request is
  kept. `analytics_console_telemetry_issues_total` counts drops, and names stored
  as `unknown`, by console and reason. A wait over an hour is stored as an hour
  and marked.
- **Limits:** 32 KiB and 50 events per request, and for each console a rate limit
  and 20,000 rows a day, separate from public ingest. Rows are kept for 90 days.
- **Not protected against:** a device on the tailnet that sets `Origin` itself can
  report false timings for a console. Browsers do not let a page do that.
- **Off switch:** with `analytics-console-capture-enabled` off, the endpoint
  answers 204 without reading the body.

The `console-latency` dashboard reads these rows.

## tRPC Procedures

Exposed at `/trpc` on the admin listener (`src/server/router.ts`):

- `overview` — Windowed traffic totals, daily buckets, per-site vitals/traffic, top pages, and top referrers
- `opsFacet` — Ops summary facet (`AnalyticsFacetSchema`) consumed by Hub and Overview funnels
- `dashboardList` / `dashboard` — Built-in dashboard metadata and computed tiles (`stat`, `trend`, `funnel`, `retention`, `table`)
- `trends` / `funnel` / `retention` / `schema` — Interactive explorer queries and event catalog
- `friction` — Top `$rageclick` / `$dead_click` hotspots with affected sessions
- `sessionTimeline` — Full chronological event stream and context for one `sessionId`
- `liveEvents` — Filtered recent events with cursor pagination
- `pinterestAttribution` — Pinterest-tagged production traffic and observed actions. Check `trafficAvailable` before interpreting traffic and `installAttributionAvailable` before interpreting install counts; unavailable numeric values are compatibility placeholders. Historical ad fields remain for existing clients; they are not a maintained feed and can be stale. `siteKey` filters traffic and observed install events, while the legacy ad scope is reported separately. `observedScoutPinterestInstalls` counts versioned events that claim to be Scout Pinterest installs. Public ingestion does not authenticate these properties, so counts are self-reported and unverified. Coverage is incomplete and cannot establish historical totals or CPI. The field is null when a campaign is selected or the server does not support it.
- `sites` — Public site registry (omits write tokens)
- `sql` (mutation) — Read-only sandboxed PostgreSQL query execution

## Discord Archive Aggregates

A Temporal workflow archives a Discord guild daily and posts aggregates here. They live in dedicated tables, not in `events`, so the 24-month event retention does not apply. Tables are generic across guilds, keyed by `guild_key` (The Storm is `tsmc`); days are UTC dates. `analytics_ro` can `SELECT` all four, so `toolkit analytics sql` can query them.

| Table                   | Key                              | Contents                                                                                                                   |
| ----------------------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `discord_guild_daily`   | `guild_key`, `day`               | `messages`, `active_authors`, `new_authors`, `joins`, `leaves`, `deleted_messages`, `member_count` (only on snapshot days) |
| `discord_channel_daily` | `guild_key`, `day`, `channel_id` | `channel_name`, `parent_id`, `messages`, `active_authors`                                                                  |
| `discord_author_daily`  | `guild_key`, `day`, `author_id`  | `messages`                                                                                                                 |
| `discord_member`        | `guild_key`, `user_id`           | `username`, `global_name`, `bot`, `joined_at`, `left_at`, `role_ids`, `last_seen_snapshot_id`                              |

Both routes use the `ANALYTICS_INTERNAL_TOKEN` bearer and return `400 validation_failed` for contract violations (schemas in `src/shared/ingest-contract.ts`, imported by Temporal as `@shepherdjerred/analytics/shared/ingest-contract.ts`):

- `POST /api/v1/internal/discord-archive-daily-stats` (`DiscordArchiveDailyStatsSyncPayload`): one transaction deletes the guild's rows from the three daily tables inside `[rangeStartDay, rangeEndDay]`, then inserts the payload rows. Replays are idempotent and days that became empty are cleared by omission. A range is at most 31 days, so the producer chunks by day range. Returns `{ days, guildRows, channelRows, authorRows }`.
- `POST /api/v1/internal/discord-archive-members` (`DiscordArchiveMembersSyncPayload`): upserts a chunk of at most 1000 members, marks them seen in `snapshotId`, and clears `left_at`. The producer sends `final: true` with the last chunk of a snapshot; members of the guild not seen in `snapshotId` and not already marked left then get `left_at = capturedAt`. Returns `{ upserted, markedLeft }`.

The `storm-product` dashboard reads `tsmc` for its Discord tiles (members and active chatters, messages per day, joins and leaves per day, top channels). Windows are fixed UTC-day windows (90 days for trends, 30 for top channels, 7 and 30 for active members) ending at the latest archived day, independent of the dashboard window selector; the tiles render empty until the first daily sync has landed. `--fixture` mode seeds 90 days of archive data.

## Retention Policy

`POST /api/v1/internal/retention` (admin listener only, bearer-authenticated with `ANALYTICS_INTERNAL_TOKEN`) prunes expired raw transient telemetry rows in bounded batches. Schemas live in `src/shared/retention-contract.ts` (`RetentionPruneRequestSchema`, `RetentionPruneResultSchema`).

- **Dry-run first:** `dryRun` defaults to `true`. Sending an empty body (`{}`) or omitting `dryRun` never deletes rows; it returns `matchedCount`, `deletedCount: 0`, `hasMore`, and up to 20 deterministic `sampleIds` (oldest `occurred_at` first). Pass `"dryRun": false` explicitly to delete.
- **Eligible targets:** Only raw transient tables are eligible:
  - `events` (default target, default `retentionDays: 365`, range `1..3650`)
  - `console_telemetry` (default `retentionDays: 90`, range `1..3650`)
- **Protected tables (never deleted):** `sites`, `persons`, `person_distinct_ids`, `daily_site_rollups`, `pinterest_entities`, `pinterest_daily_metrics`, `discord_guild_daily`, `discord_channel_daily`, `discord_author_daily`, and `discord_member`. Built-in dashboards and site configurations are never affected.
- **Exclusions & scoping:** Filter `events` to one site with `siteKey`, protect sites with `excludedSiteKeys` (`events` only), protect consoles with `excludedConsoles` (`console_telemetry` only), and protect specific row UUIDs with `excludedIds`. Mismatched scope fields (such as `excludedSiteKeys` on `console_telemetry`) fail validation with `400 validation_failed`.
- **Bounded per-call draining:** Each call processes at most `batchSize` rows (default `500`, max `5000`) and reports `hasMore: true` when additional eligible rows remain. Repeat the call until `hasMore` is `false` to drain a backlog safely.
- **Concurrency semantics:** Live deletions (`dryRun: false`) run inside a single `prisma.$transaction`, lock candidate rows with `FOR UPDATE SKIP LOCKED`, and re-verify every eligibility predicate (`occurred_at < cutoff` and all scope/exclusion filters) in the `DELETE ... RETURNING` statement under the held lock. Dry runs execute a read-only `SELECT` without acquiring row locks.

```bash
# 1. Preview expired raw events (dry-run default)
curl -X POST https://analytics.tailnet-1a49.ts.net/api/v1/internal/retention \
  -H "Authorization: Bearer $ANALYTICS_INTERNAL_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"target":"events","retentionDays":365,"batchSize":500,"excludedSiteKeys":["ts-mc"]}'

# 2. Delete one bounded batch (repeat while hasMore is true)
curl -X POST https://analytics.tailnet-1a49.ts.net/api/v1/internal/retention \
  -H "Authorization: Bearer $ANALYTICS_INTERNAL_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"target":"events","retentionDays":365,"batchSize":500,"excludedSiteKeys":["ts-mc"],"dryRun":false}'
```

## Local Development (`--fixture` Mode)

Without `--fixture`, `dev` needs `DATABASE_URL` like production and exits without it. Pass `--fixture` to run the admin server on an in-memory seeded repository (no PostgreSQL required) alongside Vite HMR:

```bash
bun --cwd packages/analytics run dev -- --fixture
```

Add `--no-vite` (or `ANALYTICS_NO_VITE=1`) to run only the API server on `http://127.0.0.1:7460`, or set `ANALYTICS_INGEST_PORT=7461` to enable the ingest listener locally.
