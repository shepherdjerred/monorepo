# `@shepherdjerred/test-engine`

Standalone test analytics, 3-scope coverage, and evaluation ops console for the monorepo.

## Capabilities

- **Test Run Ingestion (`POST /api/ingest/run`)**: Accepts normalized CI and local test run payloads (run metadata with `testClass`, `trigger`, and `coverageScope`, per-case executions across `vitest`, `vitest-browser`, `playwright`, `bun`, `cargo`, `go`, `dotnet`, `junit`, and `pytest`, plus per-workspace coverage summaries) with Bearer token authentication (`TEST_ENGINE_INGEST_TOKEN`), a 64 MiB body limit (larger uploads get HTTP 413), and idempotent upsert keyed by `(pipelineNumber, workflow)`.
- **Eval Ingestion (`POST /api/ingest/eval`)**: Accepts scheduled and manual evaluation scorecards (`suite`, `workspace`, `cadence`, `target`, primary metric/threshold, multi-metric rubrics, per-case verdicts, and optional S3 raw artifact prefixes).
- **Coverage parsers (`src/shared/coverage-parser.ts`)**: Pure parsers for `lcov.info`, Go `coverage.out`, and .NET Cobertura XML (`coverage.cobertura.xml`). Coverage snapshots are isolated per scope (`unit`, `browser`, `extended`) so nightly browser and extended snapshots never skew unit trends.
- **Typed tRPC API (`src/router.ts`)**:
  - `overview.summary`, `overview.executions` (execution and flaky test counts), `overview.matrix` (`Test Class × Trigger`), `overview.workspaces`
  - `flakes.list` & `tests.slowest`
  - `coverage.trends`, `coverage.byWorkspace` (scoped), & `coverage.comparison`
  - `evals.suites`, `evals.runs`, & `evals.detail`
  - `runs.list` (filterable by `testClass`, `trigger`, `status`, `workflow`, `branch`) & `runs.detail`
- **Ops Console UI (`src/client/`)**: Built on `@shepherdjerred/console-ui`, TanStack Router, TanStack Query, and tRPC with views for Overview (`/`), Workspaces (`/workspaces` with right-hand inspector sheet), Flaky Tests (`/flakes`), Slowest Tests (`/slow`), 3-Scope Coverage (`/coverage`), Evals (`/evals`), Runs (`/runs`), and Run Detail (`/runs/$runId`).

## Reading stored executions

`test_executions` holds one row per test per run, tens of millions in all. Every query over it lives in `src/reads/` or `src/repository-prisma-queries.ts` and follows these rules:

- Procedures that read it use `executionRead` in `src/router.ts`, and their client queries pass `CANCELLABLE`. Leaving the page then stops the SQL in PostgreSQL, not only the request.
- Callers asking for the same figures at the same time share one query (`SharedRead`).
- Whole-window scans run one at a time (`ExecutionReads`), because the database has one CPU.
- A query may run for 60 seconds, and a request may wait 110 seconds in total. After that the panel says the database took too long.
- Workspaces, and Slowest filtered to one workspace or runner, still scan the whole window and can reach those limits.

`src/execution-reads.integration.test.ts` checks the query plans on 300,000 rows and fails if one starts sorting the whole table.

## Local development & opt-in local upload

```bash
bun run --cwd packages/test-engine generate
DATABASE_URL=postgresql://... TEST_ENGINE_INGEST_TOKEN=dev-token \
  bun run --cwd packages/test-engine dev  # API on :7420 (needs PostgreSQL)
bun run --cwd packages/test-engine dev:fixture [port]  # console on seeded in-memory runs, no database
bun run --cwd packages/test-engine dev:client # Vite on :7421

# Opt-in upload of a local test/coverage run (tagged trigger="local"):
TEST_ENGINE_INGEST_URL=https://tests.tailnet-1a49.ts.net \
  TEST_ENGINE_INGEST_TOKEN="<token>" \
  bun scripts/ci/test-engine/upload.ts \
  --workflow local-browser --class browser \
  --junit-dir .ci-reports/junit --coverage-scope browser
```

## Verification

```bash
bunx turbo run generate build typecheck test lint --filter=@shepherdjerred/test-engine
bun run verify:extended -- --filter=@shepherdjerred/test-engine
bun run --cwd packages/test-engine test:browser
```

## Bootstrap environment variables

| Variable                   | Purpose                                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`             | PostgreSQL connection string (required; startup exits without it)                                           |
| `PORT` / `HOST`            | HTTP bind address (defaults to `0.0.0.0:7420`)                                                              |
| `TEST_ENGINE_INGEST_TOKEN` | Bearer token required on `POST /api/ingest/run` and `/api/ingest/eval` (required; startup exits without it) |
