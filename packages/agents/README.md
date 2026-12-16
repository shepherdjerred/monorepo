# @shepherdjerred/agents

Central Agent Registry and Brim service for the homelab. It tracks live and
historical coding agents across workstations and CI, links them to Tracker
issues, PRs, branches, artifacts, plans, and Delivery releases, and serves
workstation transcript history, subscription quotas, billing snapshots, and
shared Herdr priorities (formerly `packages/brim-service`).

PostgreSQL 18 owns durable registry state (agents, heartbeats, snapshots,
worktrees, links, plans, Brim quota readings/history, and Herdr priorities).
SeaweedFS holds encrypted Brim transcript archives and plans; a separate
rebuildable NVMe volume mirrors decrypted transcripts and `HistoryIndex`
caches locally.

## Exports

| Subpath      | Contents                                                             | Consumers                            |
| ------------ | -------------------------------------------------------------------- | ------------------------------------ |
| `./contract` | Zod wire schemas and types for agents, links, worktrees, plans, Brim | `toolkit`, Hub UI, Temporal, Tracker |
| `./router`   | `AppRouter` tRPC router type (type-only)                             | typed tRPC clients                   |

## API

### tRPC (`/trpc`)

All procedures use `@shepherdjerred/console-server` identity middleware
(scoped bearer tokens or Tailscale identity headers).

- **Agents**: `agents.register`, `agents.heartbeatBatch`, `agents.end`,
  `agents.list`, `agents.discover`, `agents.byKey`, `agents.ownership`,
  `agents.orphans`, `agents.resolveTarget`, `agents.transcript`,
  `agents.planContent`, `agents.sweepStale`. `agents.ownership` returns one
  agent, the root reached by walking `parentKey`, whether that root is live
  (`active`, `idle`, or `blocked`), direct children, and the worktrees and
  `pr` / `plan` / `artifact` / `session_archive` links for that agent and its
  descendants. `agents.orphans` lists active worktrees whose machine and path
  have no live root, or PR links grouped by `refId` whose every linked root
  is not live. Discover sets a transcript hit's `agentKey` when the source id
  matches exactly one existing agent key.
- **Links**: `links.upsert`, `links.byRef`.
- **Worktrees**: `worktrees.report`, `worktrees.markRemoved`, `worktrees.list`.
- **Plans**: `plans.upsert`, `plans.list`.
- **Brim**: `brim.overview`, `brim.quotas`, `brim.priorities`,
  `brim.setPriority`, `brim.clearPriority`, `brim.publishMacbook`,
  `brim.triggerSync`.

### Brim REST compatibility routes

Mounted alongside tRPC so Hub's `/brim` module, workstation `brim` / Herdr
clients, the MacBook collector, and Temporal's archive-refresh schedule keep
one stable wire contract:

| Client                     | Routes                                                                  | Credential Scope |
| -------------------------- | ----------------------------------------------------------------------- | ---------------- |
| Hub backend                | `GET /v1/overview`, `/v1/history/*`, `/v1/priorities`                   | `hub`            |
| Workstation Brim and Herdr | `GET /v1/quotas`, `GET /v1/priorities`, priority set, clear, and import | `device`         |
| MacBook collector          | `PUT /v1/publish/macbook`                                               | `macbook`        |
| First-party services       | tRPC read/write/link ingestion                                          | `service`        |
| Temporal                   | `POST /internal/v1/sync`, `agents.sweepStale`                           | `scheduler`      |

### Health and metrics

- `GET /healthz`: process liveness.
- `GET /readyz`: database readiness (`SELECT 1`).
- `GET /metrics`: Prometheus metrics from `@shepherdjerred/console-server`
  plus `agents_active_total`, `agents_stale_total`, `agents_by_status`, and
  `brim_archive_last_success_timestamp_seconds`.

## Architecture

Layers are enforced by `check-architecture` (`architecture.config.ts`):

`shared` → `domain` → `infrastructure` → `server`, plus `client` (React +
TanStack Router + `@shepherdjerred/console-ui` SPA served from `dist/client`).

- `src/shared/`: wire contracts (`contract.ts`, `agent-entities.ts`,
  `brim-contract.ts`) extending `@shepherdjerred/agent-identity/schema`.
- `src/domain/`: pure staleness, snapshot diffing, target resolution, and Brim
  priority revision logic.
- `src/infrastructure/`: `AgentsRepository` interface with both Prisma
  PostgreSQL (`prisma-repository.ts`) and in-memory (`in-memory-repository.ts`)
  implementations, plus the SeaweedFS/age Brim archive adapter
  (`brim-archive.ts`).
- `src/server/`: Hono + tRPC server (`app.ts`, `router.ts`, `brim-routes.ts`),
  environment parsing (`config.ts`), and `--fixture` seed data.
- `src/client/`: Fleet, Agent detail, Quotas, and Archive pages.

## Environment

| Variable                              | Required          | Purpose                                                                    |
| ------------------------------------- | ----------------- | -------------------------------------------------------------------------- |
| `AGENTS_DATABASE_URL`                 | Yes (non-fixture) | PostgreSQL connection URL (Prisma also accepts `DATABASE_URL`)             |
| `HOST` / `PORT`                       | No                | Listen address and port (default `0.0.0.0:7460`)                           |
| `AGENTS_HUB_TOKEN`                    | Optional          | Hub read token (falls back to `BRIM_HUB_TOKEN`)                            |
| `AGENTS_DEVICE_TOKEN`                 | Optional          | Workstation CLI/Herdr token (falls back to `BRIM_DEVICE_TOKEN`)            |
| `AGENTS_MACBOOK_PUBLISH_TOKEN`        | Optional          | MacBook quota publisher token (falls back to `BRIM_MACBOOK_PUBLISH_TOKEN`) |
| `AGENTS_SERVICE_TOKEN`                | Optional          | First-party service token (Tracker, Artifacts, Delivery)                   |
| `AGENTS_SCHEDULER_TOKEN`              | Optional          | Temporal scheduler token (falls back to `BRIM_SCHEDULER_TOKEN`)            |
| `AGENTS_ARCHIVE_DIR`                  | Optional          | Local mirror & `HistoryIndex` directory (falls back to `BRIM_ARCHIVE_DIR`) |
| `BRIM_ARCHIVE_BUCKET`                 | Optional          | SeaweedFS bucket name (default `brim-sessions`)                            |
| `BRIM_SYNC_AGE_IDENTITY`              | Optional          | Age decryption identity for encrypted transcript archives                  |
| `AWS_ENDPOINT_URL_S3` / `AWS_*`       | Optional          | SeaweedFS S3 endpoint, region, and access credentials                      |
| `TRUSTED_PROXIES` / `OPERATOR_LOGINS` | Optional          | Tailscale proxy IP allowlist and operator login emails                     |

Every configured bearer token must be distinct per scope.

## Workstation enrollment

1. Install the current `toolkit` and standalone `brim` builds on each client.
   Enroll `AGENTS_DEVICE_TOKEN` (or `BRIM_DEVICE_TOKEN`) through toolkit's
   workstation credential broker.
2. Point `agents.url` / `AGENTS_API_URL` (and `brim.service.url` /
   `BRIM_SERVICE_URL` while migrating) at the Agents tailnet HTTPS origin. Set
   `brim.service.shared.providers` to the provider IDs that share MacBook's
   subscription.
3. Run `toolkit agent list`, `brim --json`, and `brim metadata list` to verify
   connectivity, fleet discovery, quota reads, and Herdr priority sync.
4. Enroll the MacBook collector to publish normalized quota and billing
   snapshots to `PUT /v1/publish/macbook`.

## Cluster deployment

The homelab chart (`packages/homelab/src/cdk8s/src/cdk8s-charts/agents.ts`)
uses the prepared-service activation gate (`AGENTS_ACTIVE`). While
`AGENTS_ACTIVE` is `false`, the chart publishes an inactive marker and no
ArgoCD Application renders. When activated, it provisions a Zalando PostgreSQL
cluster (`pgdata-agents-postgresql-0`, Velero-backed), a `prisma migrate deploy`
init container, a rebuildable 64 GiB NVMe archive cache (`agents-archive`,
excluded from Velero), Tailscale ingress, and strict NetworkPolicies admitting
only the Tailscale proxy, Prometheus, Hub, Tracker, Artifacts, Delivery, and
the Temporal infra worker.

The `brim-archive-refresh` Schedule in Temporal `prod` waits for the
archive reader to finish. A cold pull checkpoints completed files every 100
downloads and commits each history source after indexing so a retry can
resume. The Temporal Activity owns the request deadline.

## Development

```bash
bun run --cwd packages/agents generate              # Prisma client into generated/
bunx turbo run build typecheck test lint --filter=@shepherdjerred/agents
bun run --cwd packages/agents test:extended         # PostgreSQL integration suite
bun run --cwd packages/agents src/index.ts --fixture # Local fixture server on :7460
```

Vite serves the development UI on port `7461` (`bun run --cwd packages/agents dev:client`)
and proxies `/healthz` and `/trpc` to `7460`.
