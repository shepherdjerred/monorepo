# @shepherdjerred/agents

Central Agent Registry for the homelab. It tracks live and historical coding
agents across workstations and CI, links them to Tracker issues, PRs, branches,
artifacts, plans, and Delivery releases, and stores shared Herdr terminal
priorities.

PostgreSQL 18 owns durable registry state (agents, heartbeats, snapshots,
worktrees, links, plans, and Herdr priorities).

## Exports

| Subpath      | Contents                                                                   | Consumers                            |
| ------------ | -------------------------------------------------------------------------- | ------------------------------------ |
| `./contract` | Zod wire schemas and types for agents, links, worktrees, plans, priorities | `toolkit`, Hub UI, Temporal, Tracker |
| `./format`   | Shared agent status, Herdr metadata, link, and LLM usage formatters        | Hub `/agents` UI                     |
| `./ui`       | Shared React presentation helpers for Hub `/agents`                        | Hub `/agents` UI                     |
| `./router`   | `AppRouter` tRPC router type (type-only)                                   | typed tRPC clients                   |
| `./server`   | Server factory, config loader, and in-memory fixture server                | Hub E2E fixtures, server tests       |

## API

### tRPC (`/trpc`)

All procedures use `@shepherdjerred/console-server` identity middleware
(scoped bearer tokens or Tailscale identity headers).

- **Agents**: `agents.register`, `agents.heartbeatBatch`, `agents.end`,
  `agents.list`, `agents.discover`, `agents.byKey`, `agents.ownership`,
  `agents.orphans`, `agents.resolveTarget`, `agents.transcript`,
  `agents.planContent`, `agents.upsertLinks`. `agents.ownership` returns one
  agent, the root reached by walking `parentKey`, whether that root is live
  (`active`, `idle`, or `blocked`), direct children, and the worktrees and
  `pr` / `plan` / `artifact` / `session_archive` links for that agent and its
  descendants. `agents.orphans` lists active worktrees whose machine and path
  have no live root, or PR links grouped by `refId` whose every linked root
  is not live.
- **Links**: `links.byRef`.
- **Worktrees**: `worktrees.report`, `worktrees.markRemoved`, `worktrees.list`.
- **Plans**: `plans.upsert`, `plans.list`.
- **Ops**: `ops.sweepStale`.
- **Priorities**: `priorities.list`.

### Herdr Priority REST routes

Mounted alongside tRPC for workstation Herdr priority sync:

| Client               | Routes                                                     | Credential Scope |
| -------------------- | ---------------------------------------------------------- | ---------------- |
| Hub backend          | `GET /v1/priorities`, `GET /v1/priorities/:core/:id`       | `hub`            |
| Workstation / Herdr  | `GET/PUT/DELETE /v1/priorities/*`, `/v1/priorities/import` | `device`         |
| First-party services | tRPC read/write/link ingestion                             | `service`        |
| Temporal             | `ops.sweepStale`, agent delivery sync                      | `scheduler`      |

### Health, metrics, and Hub redirects

- `GET /healthz`: process liveness.
- `GET /readyz`: database readiness (`SELECT 1`).
- `GET /metrics`: Prometheus metrics from `@shepherdjerred/console-server`
  plus `agents_active_total`, `agents_stale_total`, and `agents_by_status`.
- `GET /`, `GET /a/:key`, `GET /archive`: `302` redirects to canonical Hub
  `/agents`, `/agents/:key`, and `/agents/archive` (under `HUB_PUBLIC_ORIGIN`,
  defaulting to `https://hub.tailnet-1a49.ts.net`, preserving query strings).

## Architecture

Layers are enforced by `check-architecture` (`architecture.config.ts`):

`shared` → `domain` → `infrastructure` → `server`, plus `client` (shared
formatters and UI helpers consumed by Hub's `/agents` module).

- `src/shared/`: wire contracts (`contract.ts`, `priority-contract.ts`)
  extending `@shepherdjerred/agent-identity/schema`.
- `src/domain/`: pure staleness, snapshot diffing, target resolution, and Herdr
  priority revision logic (`priorities.ts`).
- `src/infrastructure/`: `AgentsRepository` interface with both Prisma
  PostgreSQL (`prisma-repository.ts`, `prisma-priorities.ts`) and in-memory
  (`in-memory-repository.ts`, `in-memory-priorities.ts`) implementations, plus
  the S3/in-memory plan/transcript store and LLM Gateway usage client.
- `src/server/`: Hono + tRPC server (`app.ts`, `router.ts`,
  `priority-routes.ts`), environment parsing (`config.ts`), and `--fixture`
  seed data.
- `src/client/`: shared formatters (`format.ts`) and UI components (`ui.tsx`)
  rendered inside Hub `/agents`.

## Environment

| Variable                                      | Required          | Purpose                                                                                |
| --------------------------------------------- | ----------------- | -------------------------------------------------------------------------------------- |
| `AGENTS_DATABASE_URL`                         | Yes (non-fixture) | PostgreSQL connection URL (Prisma also accepts `DATABASE_URL`)                         |
| `S3_ENDPOINT`                                 | Yes (non-fixture) | SeaweedFS S3 endpoint URL for plans and transcript archives                            |
| `LLM_ARCHIVE_S3_BUCKET`                       | Yes (non-fixture) | SeaweedFS bucket name for archived plans                                               |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` | Yes (non-fixture) | SeaweedFS S3 credentials                                                               |
| `AWS_REGION`                                  | No                | S3 signing region (default `us-east-1`)                                                |
| `HOST` / `PORT`                               | No                | Listen address and port (default `0.0.0.0:7460`)                                       |
| `HUB_PUBLIC_ORIGIN`                           | No                | Canonical Hub origin for browser redirects (default `https://hub.tailnet-1a49.ts.net`) |
| `AGENTS_HUB_TOKEN`                            | Optional          | Hub read token                                                                         |
| `AGENTS_DEVICE_TOKEN`                         | Optional          | Workstation CLI/Herdr token                                                            |
| `AGENTS_SERVICE_TOKEN`                        | Optional          | First-party service token (Tracker, Artifacts, Delivery)                               |
| `AGENTS_SCHEDULER_TOKEN`                      | Optional          | Temporal scheduler token                                                               |
| `TRUSTED_PROXIES` / `OPERATOR_LOGINS`         | Optional          | Tailscale proxy IP allowlist and operator login emails                                 |

Every configured bearer token must be distinct per scope.

## Cluster deployment

The homelab chart (`packages/homelab/src/cdk8s/src/cdk8s-charts/agents.ts`)
uses the prepared-service activation gate (`AGENTS_ACTIVE`). When activated, it
provisions a Zalando PostgreSQL cluster (`pgdata-agents-postgresql-0`,
Velero-backed), a `prisma migrate deploy` init container, Tailscale ingress,
and strict NetworkPolicies admitting only the Tailscale proxy, Prometheus, Hub,
Tracker, Artifacts, and the Temporal infra worker.

## Development

```bash
bun run --cwd packages/agents generate              # Prisma client into generated/
bunx turbo run build typecheck test lint --filter=@shepherdjerred/agents
bun run --cwd packages/agents test:extended         # PostgreSQL integration suite
bun run --cwd packages/agents src/index.ts --fixture # Local fixture server on :7460
```

The browser UI is served canonically at Hub `/agents`; standalone browser routes redirect to Hub.
