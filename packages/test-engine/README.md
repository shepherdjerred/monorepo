# `@shepherdjerred/test-engine`

Standalone test analytics, 3-scope coverage, and evaluation ops console for the monorepo.

## Capabilities

- **Test Run Ingestion (`POST /api/ingest/run`)**: Accepts normalized CI and local test run payloads (run metadata with `testClass`, `trigger`, and `coverageScope`, per-case executions across `vitest`, `vitest-browser`, `playwright`, `bun`, `cargo`, `go`, `dotnet`, `junit`, and `pytest`, plus per-workspace coverage summaries) with Bearer token authentication (`TEST_ENGINE_INGEST_TOKEN`), a 64 MiB body limit (larger uploads get HTTP 413), and idempotent upsert keyed by `(pipelineNumber, workflow)`.
- **Eval Ingestion (`POST /api/ingest/eval`)**: Accepts scheduled and manual evaluation scorecards (`suite`, `workspace`, `cadence`, `target`, primary metric/threshold, multi-metric rubrics, per-case verdicts, and optional S3 raw artifact prefixes).
- **Coverage parsers (`src/shared/coverage-parser.ts`)**: Pure parsers for `lcov.info`, Go `coverage.out`, and .NET Cobertura XML (`coverage.cobertura.xml`). Coverage snapshots are isolated per scope (`unit`, `browser`, `extended`) so nightly browser and extended snapshots never skew unit trends.
- **Typed tRPC API (`src/router.ts`)**:
  - `overview.summary`, `overview.matrix` (`Test Class × Trigger`), `overview.workspaces`
  - `flakes.list` & `tests.slowest`
  - `coverage.trends`, `coverage.byWorkspace` (scoped), & `coverage.comparison`
  - `evals.suites`, `evals.runs`, & `evals.detail`
  - `runs.list` (filterable by `testClass`, `trigger`, `status`, `workflow`, `branch`) & `runs.detail`
- **Ops Console UI (`src/client/`)**: Built on `@shepherdjerred/console-ui`, TanStack Router, TanStack Query, and tRPC with views for Overview (`/`), Workspaces (`/workspaces` with right-hand inspector sheet), Flaky Tests (`/flakes`), Slowest Tests (`/slow`), 3-Scope Coverage (`/coverage`), Evals (`/evals`), Runs (`/runs`), and Run Detail (`/runs/$runId`).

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

## Database migrations

A release runs `prisma migrate deploy` in the new pod while the previous
release keeps serving, so every migration must work with the previous release.
Add first, and drop or rename only once no running release uses the old name.

Two pods that start at the same moment can both run a migration. Running it a
second time must fail or change nothing. A plain `CREATE TABLE` fails, and
`DROP INDEX ... IF EXISTS` changes nothing, but an `UPDATE` that adds to a value
would count twice.

## Summary tables

Each upload also counts its results in `run_workspace_stats` (one row per run,
workspace and browser flag) and `test_day_stats` (one row per test and UTC day).
Pages don't read them yet.

`test_runs.summarised_ingest_at` holds the `ingested_at` of the upload that was
counted. Null means the run isn't counted yet. A different value means a release
without summaries replaced the results, so that day has to be counted again.

## Bootstrap environment variables

| Variable                   | Purpose                                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`             | PostgreSQL connection string (required; startup exits without it)                                           |
| `PORT` / `HOST`            | HTTP bind address (defaults to `0.0.0.0:7420`)                                                              |
| `TEST_ENGINE_INGEST_TOKEN` | Bearer token required on `POST /api/ingest/run` and `/api/ingest/eval` (required; startup exits without it) |
