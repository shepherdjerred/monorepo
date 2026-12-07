# `@shepherdjerred/test-engine`

Standalone test analytics and coverage ops console for the monorepo.

## Capabilities

- **Ingestion (`POST /api/ingest/run`)**: Accepts normalized CI test run payloads (run metadata, per-case executions, and per-workspace coverage summaries) with Bearer token authentication (`TEST_ENGINE_INGEST_TOKEN`) and idempotent upsert keyed by `(pipelineNumber, workflow)`.
- **Coverage parsers (`src/shared/coverage-parser.ts`)**: Pure parsers for `lcov.info`, Go `coverage.out`, and .NET Cobertura XML (`coverage.cobertura.xml`).
- **Typed tRPC API (`src/router.ts`)**:
  - `overview.summary`
  - `flakes.list`
  - `tests.slowest`
  - `coverage.trends` & `coverage.byWorkspace`
  - `runs.list` & `runs.detail`
- **Ops Console UI (`src/client/`)**: Built on `@shepherdjerred/console-ui`, TanStack Router, TanStack Query, and tRPC with views for Overview (`/`), Flaky Tests (`/flakes`), Slowest Tests (`/slow`), Coverage (`/coverage`), Runs (`/runs`), and Run Detail (`/runs/$runId`).

## Local development

```bash
bun run --cwd packages/test-engine generate
bun run --cwd packages/test-engine dev        # API on :7420
bun run --cwd packages/test-engine dev:client # Vite on :7421
```

## Verification

```bash
bunx turbo run generate build typecheck test lint --filter=@shepherdjerred/test-engine
bun run verify:extended -- --filter=@shepherdjerred/test-engine
bun run --cwd packages/test-engine test:browser
```

## Bootstrap environment variables

| Variable                   | Purpose                                                    |
| -------------------------- | ---------------------------------------------------------- |
| `DATABASE_URL`             | PostgreSQL connection string (in-memory fallback if unset) |
| `PORT` / `HOST`            | HTTP bind address (defaults to `0.0.0.0:7420`)             |
| `TEST_ENGINE_INGEST_TOKEN` | Bearer token required on `POST /api/ingest/run` when set   |
