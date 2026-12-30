# `@shepherdjerred/mail`

First-party outbound transactional mail broker and operator console for the homelab.

`@shepherdjerred/mail` accepts outbound email from first-party services and self-hosted cluster workloads over authenticated HTTP (`:7371`) and `STARTTLS` ESMTP (`:25`), persists every message and raw MIME payload (`BYTEA`) in PostgreSQL via Prisma 7 (`@prisma/adapter-pg`), drains deliveries through Fastmail SMTP submission (`smtp.fastmail.com:587`), and serves a Hub-style operator web console and Prometheus metrics on `:7370`.

## Architecture & Listeners

| Port    | Protocol           | Surface & Purpose                                                                                                                                                                                    |
| ------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `:7370` | HTTP               | Operator web console SPA (`/`, `/messages/:id`), the admin tRPC router (`/trpc`), the admin REST API (`/api/admin/*`), liveness/readiness probes (`/healthz`, `/readyz`), and Prometheus `/metrics`. |
| `:7371` | HTTP (`Bearer`)    | Authenticated in-cluster submission API using per-caller tokens: the submission tRPC router (`/trpc`) and REST `POST /v1/messages` and `GET /v1/messages/:id`, served side by side.                  |
| `:25`   | ESMTP (`STARTTLS`) | In-cluster SMTP submission listener for third-party workloads (`alertmanager`, `storm-forum-prod`, `bugsink`, `seerr`) authenticating with caller credentials.                                       |

Both HTTP listeners start through the shared server kit
(`@shepherdjerred/console-server`): health, request logs, tracing, error
handling and per-route request metrics are the kit's. The console listener is
`mail_http_request_duration_seconds`; the submission listener is
`mail_api_http_request_duration_seconds`, registered into the same registry so
`:7370/metrics` scrapes both. SMTP is untouched.

### Submission API

Callers send through the typed client, `@shepherdjerred/mail/sender`:

```ts
import { createMailSender, MailCallError } from "@shepherdjerred/mail/sender";

const mail = createMailSender({ baseUrl: env.MAIL_API_URL, token });
const { id, deduplicated } = await mail.send({
  to: ["ops@sjer.red"],
  from: "Media <media@sjer.red>",
  subject: "Your request is ready",
  plainBody: "…",
  idempotencyKey: attemptId,
});
const receipt = await mail.receipt(id);
```

It calls the `messages.send` and `messages.receipt` procedures (types from the
server's router; the server validates input and output with
`src/shared/contract.ts`). A failure is a `MailCallError` whose `kind` is
`invalid` (400), `unauthorized` (401), `forbidden` (403), `not-found` (404),
`rate-limited` (429), `failed`, or `unreachable` (no answer: a send's outcome
is unknown). A send through the client stores exactly what the same REST
request stores (`src/server/send-parity.test.ts`).

The caller's bearer token and sender-domain allowlist are the same for both
surfaces. Each authenticated call increments
`mail_api_requests_total{surface="rest"|"trpc",operation="send"|"receipt",client_id}`.

### REST callers left

Serve both, move callers, then delete. Every REST route stays until its
request count has stayed at zero across a full release of every caller.

| Route                                | First-party callers left                                                                                                                                    |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v1/messages`                  | None once Hub (`alert-dashboard`), Errors and Temporal are on this version (Media, Hub, Errors and Temporal all send through `@shepherdjerred/mail/sender`) |
| `GET /v1/messages/:id`               | None once Media is on this version (Media read receipts through it)                                                                                         |
| `GET /api/admin/overview`            | None; the console reads `overview`                                                                                                                          |
| `GET /api/admin/messages`            | None; the console reads `messages.list`. The plan's live email checks read stored messages by hand                                                          |
| `GET /api/admin/messages/:id`        | None; the console reads `messages.get`. The plan's live email checks read stored messages by hand                                                           |
| `POST /api/admin/messages/:id/retry` | None; the console calls `messages.retry`                                                                                                                    |

The deletion gate is `mail_api_requests_total{surface="rest",client_id="…"}`
per caller, and `mail_http_request_duration_seconds_count{route="…"}` /
`mail_api_http_request_duration_seconds_count{route="…"}` per route.

### Outbox & Fastmail Relay State Machine

1. **Ingress & Deduplication**: Callers submit structured payloads (`POST /v1/messages` validated with `SendMessageRequestSchema` in `src/shared/contract.ts`) or raw RFC 5322 MIME messages over `STARTTLS` SMTP (`:25`, parsed with `postal-mime`). When an `idempotencyKey` is supplied on `:7371`, duplicate submissions for the same caller return the existing message receipt with `deduplicated: true`.
2. **Durable Queue (`queued`)**: Accepted messages are written into PostgreSQL (`messages` table, with exact raw RFC 5322 MIME bytes in `raw_mime` `BYTEA`, normalized headers, envelope sender/recipients, and `next_attempt_at`). Unit tests and pre-cutover fallback can still run in-memory/SQLite when `DATABASE_URL` is unset.
3. **Relay Drain (`sending` -> `sent` | `retrying` | `failed`)**:
   - While Flags boolean flag `mail-relay-enabled` is `true`, the background relay worker atomically claims due `queued` / `retrying` rows (`FOR UPDATE SKIP LOCKED` -> `status = "sending"`) and submits them to Fastmail (`smtp.fastmail.com:587`).
   - Every upstream SMTP attempt is recorded in `delivery_attempts` (`attemptNumber`, `startedAt`, `finishedAt`, `durationMs`, `outcome`, `smtpCode`, `smtpResponse`, `error`).
   - `2xx` responses transition the message to `sent` and stamp `sentAt`.
   - `4xx` / transient network errors record `transient_error` and schedule exponential backoff in `retrying` (`nextAttemptAt`) until the max attempt budget is exhausted.
   - `5xx` permanent rejections (or exhausted retries) record `permanent_error`, transition to `failed`, and stamp `failedAt`.
4. **Manual Recovery & Retention**: Operators inspect full payloads, headers, and SMTP attempt transcripts in the `:7370` console and trigger `POST /api/admin/messages/:id/retry` on `failed` or `retrying` messages to re-queue delivery immediately. Terminal (`sent` / `failed`) rows older than `retentionDays` are pruned automatically, and operators can also run bounded sweeps on demand:
   - **Entry points**: Invoke `POST /api/admin/retention` (REST) or `retention.run` (tRPC) on the `:7370` admin listener; the `:7371` submission API does not expose retention.
   - **Dry-run preview first**: `dryRun` defaults to `true`, returning `candidateCount`, `sampleIds`, `cutoffIso`, and `hasMore` without deleting rows (`deletedCount: 0`). Pass `dryRun: false` explicitly to delete matching terminal records.
   - **Bounded batches & window**: `retentionDays` overrides the `mail-settings` default (`30`) within `1..3650`, and `batchSize` bounds each call (default `100`, max `500`). Repeat calls while `hasMore` is `true` to drain a backlog.
   - **Per-call exclusions**: Supply `excludeIds` (up to `1000` message IDs) to protect specific rows during a sweep. `excludeIds` applies **only to that individual call**, not to subsequent automatic pruning or later manual runs.

### PostgreSQL Storage, Prisma Migrations, and SQLite Cutover

- **Schema & Migrations**: Defined in `prisma/schema.prisma` (`messages`, `delivery_attempts`, and `meta`) with checked-in SQL migrations under `prisma/migrations/`. The `prisma-migrate` init container runs `bunx --no-install prisma migrate deploy` before every server start.
- **One-Shot Verified Cutover (`src/migration/import-sqlite.ts`)**: Runs as the `sqlite-import` init container right after `prisma-migrate` with the legacy `mail-data` PVC mounted **read-only** at `/var/lib/mail`. Because Mail uses `DeploymentStrategy.recreate()`, the previous SQLite pod stops first; the importer stages a private copy of `mail.sqlite` (plus any `-wal`/`-shm` sidecars) in `/tmp`, copies every row and raw MIME `BYTEA` payload in one PostgreSQL transaction, advances `delivery_attempts_id_seq`, and verifies row counts, per-message and aggregate SHA-256 raw-byte parity, and every repository read path before writing `meta.storage_cutover`. Subsequent restarts see the cutover marker and exit `0` immediately without touching SQLite or overwriting PostgreSQL.
- **Step-2 Cleanup Gate**: The legacy `mail-data` PVC and SQLite store/importer stay in place until live cutover parity and a fresh Velero backup of `pgdata-mail-postgresql-0` are verified. Once verified, step 2 removes the SQLite store, the `sqlite-import` init container, and the `mail-data` claim.

## Configuration & Feature Flags

Bootstrap and credentials are provided via environment variables (`src/server/config.ts`); operational behavior is governed dynamically via `@shepherdjerred/feature-flags` (`mail/prod`).

### Feature Flags (`mail/prod`)

| Flag Key             | Type      | Default                                                                               | Purpose                                                                                                           |
| -------------------- | --------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `mail-relay-enabled` | `boolean` | `true`                                                                                | Drains queued outbound mail from the outbox to Fastmail SMTP submission; when `false`, submissions queue safely.  |
| `mail-settings`      | `variant` | `{"retentionDays":30,"maxPerClientPerTenMinutes":200,"allowCleartextSmtpAuth":false}` | JSON operational settings for outbox retention window, per-caller 10-minute rate limit, and SMTP TLS auth policy. |

### Environment Variables

| Variable                                             | Purpose                                                                                                        |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `HOST` / `PORT`                                      | Bind address (`0.0.0.0`) and port (`7370`) for the operator console, admin API, probes, and `/metrics`.        |
| `MAIL_API_PORT`                                      | Port for the authenticated in-cluster `/v1/messages` HTTP submission listener (`7371` in production).          |
| `MAIL_SMTP_PORT`                                     | Port for the in-cluster `STARTTLS` ESMTP submission listener (`25` in production).                             |
| `DATABASE_URL`                                       | PostgreSQL connection string for Prisma (`PostgresMailStore`, used in production via `mail-postgresql`).       |
| `MAIL_DATABASE_PATH`                                 | Optional SQLite database path used only when `DATABASE_URL` is unset (defaults to `:memory:` in unit tests).   |
| `MAIL_CLIENTS_JSON`                                  | JSON map of caller IDs (`alert-dashboard`, `media`, `temporal`, `alertmanager`, etc.) to credentials/scopes.   |
| `FASTMAIL_SMTP_HOST` / `FASTMAIL_SMTP_PORT`          | Upstream SMTP submission endpoint (defaults to `smtp.fastmail.com` and `587`).                                 |
| `FASTMAIL_SMTP_USERNAME`                             | Fastmail SMTP submission username (1Password-backed secret).                                                   |
| `FASTMAIL_SMTP_PASSWORD`                             | Fastmail app password for outbound SMTP submission (1Password-backed secret).                                  |
| `FASTMAIL_SMTP_REQUIRE_TLS`                          | Require TLS on upstream Fastmail SMTP connections (defaults to `true`).                                        |
| `MAIL_SMTP_TLS_CERT_PATH` / `MAIL_SMTP_TLS_KEY_PATH` | PEM certificate and private key paths served by `STARTTLS` on `:25` (cert expiry surfaced in console).         |
| `MAIL_SMTP_HOSTNAME`                                 | ESMTP banner hostname advertised on `:25` (defaults to `mail.mail.svc.cluster.local`).                         |
| `MAIL_RELAY_ENABLED_FALLBACK`                        | Bootstrap fallback (`true` / `false`) for `mail-relay-enabled` when feature flags are disabled or unreachable. |
| `FEATURE_FLAGS_MODE`                                 | `@shepherdjerred/feature-flags` mode (`disabled`, `flags`, `static`) targeting deployment `mail/prod`.         |

## Operator Web Console

The `:7370` SPA (`src/client/`) shares the `@shepherdjerred/console-ui` design system and `ops-theme` preference (`system` / `light` / `dark`) with Hub, Flags, and Go links:

- **Outbox (`/`)**: Headline `FigureStrip` (`Queued / retrying`, `Sent (24h)`, `Failed (24h)`, `Stored`), Fastmail relay & SMTP TLS certificate expiry status in `HeaderBar`, sidebar filters by delivery state and caller (`Hub`, `Media`, `Temporal`, `Alertmanager`, `Storm Forum`, `Bugsink`, `Seerr`), `/` keyboard search shortcut, and accessible `America/Los_Angeles` message table, 50 messages a page, newest first (`?offset=`; changing a filter returns to the first page).
- **Message Detail (`/messages/:id`)**: Structured envelope/header metadata, one-click `Retry delivery` for `failed` and `retrying` messages, plain-text body view, strictly sandboxed HTML preview (`<iframe sandbox="" referrerPolicy="no-referrer" srcDoc={...} />`), and SMTP delivery attempt + header tables.

The console is routed by TanStack Router (`src/client/router.tsx`, code-based
routes; `?status=`, `?client=`, `?q=` and `?offset=` validated with Zod, an
invalid value dropped) and reads through the admin tRPC router with TanStack Query
(`@shepherdjerred/console-client`). After a navigation, focus moves to the new
page's title, also when only the outbox page changes. The admin procedures (`overview`, `messages.list`,
`messages.get`, `messages.retry`) keep the REST admin API's trust rule: the
console port is reached only through the Tailscale ingress.

## Development

Run commands from `packages/mail` (or via root `bunx turbo run ... --filter=@shepherdjerred/mail`):

```bash
bun run generate        # Generate Prisma 7 client into generated/prisma
bun run migrate:deploy  # Apply Prisma PostgreSQL migrations against DATABASE_URL
bun run dev             # Start Vite dev server on 127.0.0.1:7373 (proxies /api, /trpc, /metrics, /healthz, /readyz to 127.0.0.1:7370)
bun run start           # Run the Bun mail broker entrypoint (src/index.ts)
bun run build           # Build production client assets into dist/client
bun run typecheck       # Run native TypeScript strict typecheck
bun run test            # Run Vitest unit suites under src/ (excludes PostgreSQL integration suites)
bun run test:extended   # Run PostgreSQL contract and SQLite->PostgreSQL cutover parity suites
bun run lint            # Run Oxlint with zero warnings allowed
```
