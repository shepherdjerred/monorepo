# Feeds

First-party RSS and Atom aggregator (`@shepherdjerred/feeds`) backed by Prisma on its own PostgreSQL cluster (`feeds-postgresql`), with a Tailscale-only listing console (`@shepherdjerred/console-ui`) and an isolated Google Reader API listener tailored to NetNewsWire (`ReaderAPICaller`).

## HTTP Surfaces

The server exposes two listeners with strict surface separation:

- **Primary listener (`PORT`, `7430` in production, started via `@shepherdjerred/console-server`):**
  - `GET /healthz`: Kubelet and blackbox liveness probe (`200 ok`).
  - `GET /readyz`: Readiness probe checking PostgreSQL connectivity (`200 ready` / `503 not ready`).
  - `GET /metrics`: Prometheus gauges, per-surface HTTP request counters (`feeds_http_requests_total`), and `@shepherdjerred/console-server` request duration histograms (`feeds_http_request_duration_seconds`).
  - `/trpc/*`: Typed tRPC router (`@shepherdjerred/feeds/trpc-contract`) used by the browser console (`summary.get`, `entries.list`, `entries.updateState`, `entries.markAllRead`, `feeds.list`, `feeds.create`, `feeds.update`, `feeds.delete`, `refresh.run` — Tailscale viewer + same-origin `Origin` checks on writes) and by Temporal `feeds-refresh` (`internal.refresh` — `Authorization: Bearer $FEEDS_MACHINE_TOKEN`). Iris sends `$FEEDS_ASSISTANT_TOKEN`, because its Mac is a tagged tailnet node with no login; that token reads feeds and entries, marks entries and refreshes, and nothing else.
  - `/api/greader.php/*`: Fixed outside protocol — Google Reader API endpoints (`ClientLogin` + `GoogleLogin auth=<token>` + HMAC write token `T=`).
  - `/api/v1/*` and `POST /internal/refresh` (compatibility REST routes): Kept beside `/trpc/*` calling the same `FeedsService` handlers under the serve-both migration rule. Deletion gate: remove `/api/v1/*` and `/internal/refresh` once `sum by (route) (increase(feeds_http_request_duration_seconds_count{service="feeds",route=~"/api/v1/.*|/internal/refresh"}[7d]))` and `sum by (route) (increase(feeds_http_requests_total{surface="console",route=~"v1_.*|internal_refresh"}[7d]))` both drop to zero in production.
  - `/*` (Vite SPA on TanStack Router + `@trpc/tanstack-react-query`): Protected by verified Tailscale ingress proxy peer IP (`FEEDS_INGRESS_IDENTITY_DIR` in Kubernetes or `FEEDS_TRUSTED_PROXIES` locally), `Tailscale-User-Login` (`FEEDS_OPERATOR_LOGINS`), and same-origin `Origin` checks (`FEEDS_PUBLIC_ORIGIN`) on writes.
- **Public Reader API listener (`FEEDS_READER_PORT`, `7431` in production):**
  - Mounted behind `https://feeds.sjer.red` via Cloudflare Tunnel so iOS NetNewsWire can sync off-tailnet.
  - Serves **only** `GET /healthz` and `/api/greader.php/*`. All console, `/trpc/*`, `/api/v1/*`, `/metrics`, and `/internal/*` paths return `404`, and `Tailscale-*` headers are never consulted.

## Subscription Ownership

- **Code-owned (`source = 'code'`):** Public feeds across `Engineering & Infra`, `AI`, and `Essays & Personal Blogs` live in `src/catalog/catalog.ts` alongside typed single or multi-clause `AutoReadRule` definitions matching `title`, `url`, or parsed RSS/Atom `<category>` tags (`STRICT_RELEASE_RULES`, `BLOG_PRERELEASE_RULE`, negated `AI_SDK_ONLY_RULE`, vendor noise rules, and `hidden: true`). Server startup reconciles `source = 'code'` categories and feeds transactionally into PostgreSQL, removes obsolete managed categories, and retroactively sweeps unstarred unread entries against updated `autoRead` rules without touching user feeds. Reader API and UI mutations against `code` feeds return `403`.
- **User-owned (`source = 'user'`):** Private credential-bearing feeds (such as LWN subscriber URLs) and feeds added via NetNewsWire `quickadd` or the console dialog live in PostgreSQL. Query strings on `user` feed URLs are redacted (`?[REDACTED]`) in logs, error messages, and console listing responses.

## Storage

The server reads and writes through `FeedsRepository` (`src/server/types.ts`), served by `PostgresFeedsStore` (`src/server/postgres/store.ts`): Prisma on `DATABASE_URL` (required), with schema and migrations in `prisma/`. Writes run one at a time, each in its own transaction, so entry IDs stay newest-highest.

One contract suite (`src/server/contract/`) defines the store's behaviour and runs against PostgreSQL in the extended test tier.

Search matches titles and authors. PostgreSQL stores a tsvector literal built by `src/server/search/search-tokens.ts`, which tokenizes exactly as SQLite FTS5's `unicode61` tokenizer did (its per-code-point table, `unicode61-table.json`, is checked against SQLite for every code point by `search-tokens.test.ts`; `bun run generate:unicode61` rewrites it). The same query therefore returns the same entries that FTS5 did, newest first.

## Retention

Entry retention is dry-run-first and runs in bounded batches on the primary listener only:

- **Entry points:**
  - Operator console: `POST /api/v1/admin/retention` and tRPC `retention.run` (Tailscale operator identity + same-origin `Origin` checks).
  - Machine/automation: `POST /internal/retention` and tRPC `internal.retention` (`Authorization: Bearer $FEEDS_MACHINE_TOKEN`).
  - The public Reader API listener (`FEEDS_READER_PORT`) does **not** expose any retention endpoint (all retention paths return `404`).
- **Dry-run preview first:** `dryRun` defaults to `true` (including on empty POST bodies `{}` / `""`), running a read-only `SELECT` without acquiring row locks or deleting rows. Preview `matchedCount`, `hasMore`, and bounded `sampleIds` (up to 20 IDs) before passing `dryRun: false`.
- **Bounded batches & protections:** Live runs (`dryRun: false`) lock up to `batchSize` rows (default `100`, max `500`) inside a PostgreSQL transaction with `FOR UPDATE SKIP LOCKED`, re-verify eligibility under the lock before `DELETE`, and return `hasMore` so callers can drain iteratively. Only read, unstarred entries older than `retentionDays` (default `120`, range `1..3650`) are eligible; unread entries, starred entries, and at least the latest `keepLatestPerFeed` entries of every feed (default `1`, range `1..5000`) are always protected.
- **Per-call exclusions:** `excludeIds` (up to `1000` positive entry IDs) excludes those entries from **that individual call only**; pass them again on subsequent batch calls if you want them skipped across a multi-batch drain.

## Commands

```bash
bun run dev        # Vite client dev server (:7432 -> :7430)
bun run start      # Start Bun HTTP server
bun run build      # Build Vite client bundle to dist/client
bun run typecheck  # Type-check with tsgo
bun run test       # Run Vitest unit, protocol, SSRF, and UI suites
bun run test:extended  # PostgreSQL store contract and search parity suites
bun run lint       # Run oxlint
```
