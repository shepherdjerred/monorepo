# `@shepherdjerred/mail`

First-party outbound transactional mail broker and operator console for the homelab.

`@shepherdjerred/mail` accepts outbound email from first-party services and self-hosted cluster workloads over authenticated HTTP (`:7371`) and `STARTTLS` ESMTP (`:25`), persists every message in a durable SQLite WAL outbox, drains deliveries through Fastmail SMTP submission (`smtp.fastmail.com:587`), and serves a Hub-style operator web console and Prometheus metrics on `:7370`.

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

| Route                                | First-party callers left                                                                                                                                                                |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v1/messages`                  | Hub (`alert-dashboard`), Errors and Temporal. Media sends through the client. The alert-mail callers move in a follow-up, once a live Media send through tRPC is verified by the metric |
| `GET /v1/messages/:id`               | None once Media is on this version (Media read receipts through it)                                                                                                                     |
| `GET /api/admin/overview`            | None; the console reads `overview`                                                                                                                                                      |
| `GET /api/admin/messages`            | None; the console reads `messages.list`. The plan's live email checks read stored messages by hand                                                                                      |
| `GET /api/admin/messages/:id`        | None; the console reads `messages.get`. The plan's live email checks read stored messages by hand                                                                                       |
| `POST /api/admin/messages/:id/retry` | None; the console calls `messages.retry`                                                                                                                                                |

The deletion gate is `mail_api_requests_total{surface="rest",client_id="…"}`
per caller, and `mail_http_request_duration_seconds_count{route="…"}` /
`mail_api_http_request_duration_seconds_count{route="…"}` per route.

### Outbox & Fastmail Relay State Machine

1. **Ingress & Deduplication**: Callers submit structured payloads (`POST /v1/messages` validated with `SendMessageRequestSchema` in `src/shared/contract.ts`) or raw RFC 5322 MIME messages over `STARTTLS` SMTP (`:25`, parsed with `postal-mime`). When an `idempotencyKey` is supplied on `:7371`, duplicate submissions for the same caller return the existing message receipt with `deduplicated: true`.
2. **Durable Queue (`queued`)**: Accepted messages are written synchronously into SQLite (`WAL` mode) with status `queued`, normalized headers, raw MIME bytes, envelope sender/recipients, and `nextAttemptAt`.
3. **Relay Drain (`sending` -> `sent` | `retrying` | `failed`)**:
   - While Flags boolean flag `mail-relay-enabled` is `true`, the background relay worker claims due `queued` / `retrying` rows (`status = "sending"`) and submits them to Fastmail (`smtp.fastmail.com:587`).
   - Every upstream SMTP attempt is recorded in `delivery_attempts` (`attemptNumber`, `startedAt`, `finishedAt`, `durationMs`, `outcome`, `smtpCode`, `smtpResponse`, `error`).
   - `2xx` responses transition the message to `sent` and stamp `sentAt`.
   - `4xx` / transient network errors record `transient_error` and schedule exponential backoff in `retrying` (`nextAttemptAt`) until the max attempt budget is exhausted.
   - `5xx` permanent rejections (or exhausted retries) record `permanent_error`, transition to `failed`, and stamp `failedAt`.
4. **Manual Recovery & Retention**: Operators inspect full payloads, headers, and SMTP attempt transcripts in the `:7370` console and trigger `POST /api/admin/messages/:id/retry` on `failed` or `retrying` messages to re-queue delivery immediately. Terminal rows older than `retentionDays` are pruned automatically.

## Configuration & Feature Flags

Bootstrap and credentials are provided via environment variables (`src/server/config.ts`); operational behavior is governed dynamically via `@shepherdjerred/feature-flags` (`mail/prod`).

### Feature Flags (`mail/prod`)

| Flag Key             | Type      | Default                                                                               | Purpose                                                                                                           |
| -------------------- | --------- | ------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `mail-relay-enabled` | `boolean` | `true`                                                                                | Drains queued outbound mail from SQLite WAL to Fastmail SMTP submission; when `false`, submissions queue safely.  |
| `mail-settings`      | `variant` | `{"retentionDays":30,"maxPerClientPerTenMinutes":200,"allowCleartextSmtpAuth":false}` | JSON operational settings for outbox retention window, per-caller 10-minute rate limit, and SMTP TLS auth policy. |

### Environment Variables

| Variable                                             | Purpose                                                                                                        |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `HOST` / `PORT`                                      | Bind address (`0.0.0.0`) and port (`7370`) for the operator console, admin API, probes, and `/metrics`.        |
| `MAIL_API_PORT`                                      | Port for the authenticated in-cluster `/v1/messages` HTTP submission listener (`7371` in production).          |
| `MAIL_SMTP_PORT`                                     | Port for the in-cluster `STARTTLS` ESMTP submission listener (`25` in production).                             |
| `MAIL_DATABASE_PATH`                                 | Filesystem path to the SQLite WAL database file (defaults to `:memory:` when unset in tests/local dev).        |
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

- **Outbox (`/`)**: Headline `FigureStrip` (`Queued / retrying`, `Sent (24h)`, `Failed (24h)`, `Stored`), Fastmail relay & SMTP TLS certificate expiry status in `HeaderBar`, sidebar filters by delivery state and caller (`Hub`, `Media`, `Temporal`, `Alertmanager`, `Storm Forum`, `Bugsink`, `Seerr`), `/` keyboard search shortcut, and accessible `America/Los_Angeles` message table.
- **Message Detail (`/messages/:id`)**: Structured envelope/header metadata, one-click `Retry delivery` for `failed` and `retrying` messages, plain-text body view, strictly sandboxed HTML preview (`<iframe sandbox="" referrerPolicy="no-referrer" srcDoc={...} />`), and SMTP delivery attempt + header tables.

The console is routed by TanStack Router (`src/client/router.tsx`, code-based
routes; `?status=`, `?client=` and `?q=` validated with Zod, an invalid value
dropped) and reads through the admin tRPC router with TanStack Query
(`@shepherdjerred/console-client`). After a navigation, focus moves to the new
page's title. The admin procedures (`overview`, `messages.list`,
`messages.get`, `messages.retry`) keep the REST admin API's trust rule: the
console port is reached only through the Tailscale ingress.

## Development

Run commands from `packages/mail` (or via root `bunx turbo run ... --filter=@shepherdjerred/mail`):

```bash
bun run dev         # Start Vite dev server on 127.0.0.1:7373 (proxies /api, /trpc, /metrics, /healthz, /readyz to 127.0.0.1:7370)
bun run start       # Run the Bun mail broker entrypoint (src/index.ts)
bun run build       # Build production client assets into dist/client
bun run typecheck   # Run native TypeScript strict typecheck
bun run test        # Run Vitest unit and render suites under src/
bun run lint        # Run ESLint with zero warnings allowed
```
