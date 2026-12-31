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

## Database migrations

A release runs `prisma migrate deploy` in the new pod while the previous
release keeps serving, so every migration must work with the previous release.
Add first, and drop or rename only once no running release uses the old name.

Prisma holds a database lock while it migrates, so a second pod waits, and fails
if the lock isn't free within 10 seconds. With that lock turned off
(`PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK`), two pods can both run a migration.
Running it a second time should still fail or change nothing. A plain
`CREATE TABLE` fails, and `DROP INDEX ... IF EXISTS` changes nothing, but an
`UPDATE` that adds to a value would count twice.

`ALTER TABLE` waits for running queries on that table, and later uploads and
pages wait behind it. On a table they use, give up after a short `lock_timeout`
and try again, as `20261225110000_execution_summaries` does.

### Repair a failed summary migration

If `20261225110000_execution_summaries` runs out of attempts, it fails with
`test_runs stayed busy` and leaves no changes. If its pod is killed instead,
PostgreSQL carries on without it and may still finish the changes. Either way the
previous release keeps serving, and Prisma refuses later releases with `P3009`.

1. Wait until this returns no rows. A migration can carry on for about 5 minutes:

   ```sql
   SELECT pid, state, query_start FROM pg_stat_activity
   WHERE query LIKE '%CREATE TABLE "run_workspace_stats"%'
     AND state <> 'idle' AND pid <> pg_backend_pid();
   ```

2. Check Prisma's record and whether the tables exist:

   ```sql
   SELECT started_at, finished_at, rolled_back_at FROM _prisma_migrations
   WHERE migration_name = '20261225110000_execution_summaries';
   SELECT to_regclass('run_workspace_stats'), to_regclass('test_day_stats');
   ```

   If any row has a `finished_at`, stop: the migration succeeded, and the new
   release may be using the tables. If the tables don't exist, go to step 4.

3. The tables exist but the migration isn't recorded as finished, so no release
   uses them yet. Confirm that both counts are 0, and stop if they aren't:

   ```sql
   SELECT (SELECT COUNT(*) FROM run_workspace_stats),
     (SELECT COUNT(*) FROM test_day_stats);
   ```

   Then remove the changes. If this fails with `lock timeout`, run `ROLLBACK` and
   try again:

   ```sql
   BEGIN;
   SET LOCAL lock_timeout = '2s';
   DROP TABLE run_workspace_stats, test_day_stats;
   ALTER TABLE test_runs DROP COLUMN summarised_ingest_at,
     DROP COLUMN summarised_day;
   COMMIT;
   ```

4. Mark the attempt as rolled back. Run this in the previous release's running
   pod, because the new pod can't start:

   ```bash
   bunx --no-install prisma migrate resolve \
     --rolled-back 20261225110000_execution_summaries
   ```

5. Let the new pod restart, or release again.

## Summary tables

Each upload also counts its results in `run_workspace_stats` (one row per run,
workspace and browser flag) and `test_day_stats` (one row per test and UTC day).
Pages don't read them yet.

`test_runs.summarised_ingest_at` holds the `ingested_at` of the upload that was
counted. Null means the run isn't counted yet. A different value means a release
without summaries replaced the results. Then two days have to be counted again:
`summarised_day`, where the old results were counted, and the day of
`started_at`, if the replacement changed it.

### Count runs stored before the summaries

Start this Workflow after the release with the summary tables is live and the
last older pod is gone. An older pod stores runs without counting them, so if one
was still running, start it again afterwards:

```bash
toolkit temporal --namespace prod workflow start \
  --workflow-id test-engine-summary-backfill \
  --type runTestEngineBackfill --task-queue monorepo-workflows \
  --input '{"day": "2026-12-14"}'
```

Start with one old day, as above. Once that succeeds, start it with `{}` for all
days.

It counts 5 runs at a time with a 5-second pause (`runsPerStep` and
`pauseSeconds` change that), then compares each day with its stored results. It
only writes the summary tables. Cancel it to pause, and start it again to resume.

It stops itself with `TestEngineUploadsTroubled` if an upload fails, or takes
longer than 3 seconds plus 0.25 milliseconds per result. Find out why before you
start it again. Test Engine forgets such an upload when it restarts, and can't
see uploads that never reach it.

It fails and lists the days if any still differ. To count those days again, start
it with `{"recountDifferingDays": true}`. Uploads wait while a day is recounted.

## Retention

`POST /api/maintenance/retention` prunes old `test_runs` rows (and cascades to
child `test_executions`, `coverage_runs`, `workspace_coverages`, and
`run_workspace_stats`) in bounded batches. Shared `test_cases` definitions and
compact `test_day_stats` daily aggregates are preserved.

The endpoint requires the same `Authorization: Bearer <TEST_ENGINE_INGEST_TOKEN>`
header as `/api/ingest/*` and defaults to a read-only dry-run:

| Parameter        | Default | Bounds    | Notes                                                      |
| ---------------- | ------- | --------- | ---------------------------------------------------------- |
| `retentionDays`  | `30`    | `1..3650` | Deletes runs with `started_at < now - retentionDays` (UTC) |
| `batchLimit`     | `500`   | `1..5000` | Maximum runs deleted per call (`hasMore` signals more)     |
| `dryRun`         | `true`  | boolean   | `true` runs read-only SELECTs without row locks            |
| `excludedRunIds` | `[]`    | max `500` | Run IDs explicitly protected from deletion                 |

When `dryRun` is `false`, PostgreSQL executes inside a transaction using
`SELECT ... FOR UPDATE SKIP LOCKED` on candidate `test_runs` rows and
re-verifies the cutoff and exclusion predicates on `DELETE ... RETURNING "id"`
so concurrent ingests and maintenance runs never race.

```bash
# Preview (dry-run default: 30 days, batchLimit 500):
curl -sS -X POST https://tests.tailnet-1a49.ts.net/api/maintenance/retention \
  -H "Authorization: Bearer $TEST_ENGINE_INGEST_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{}'

# Execute one bounded batch:
curl -sS -X POST https://tests.tailnet-1a49.ts.net/api/maintenance/retention \
  -H "Authorization: Bearer $TEST_ENGINE_INGEST_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"dryRun": false, "retentionDays": 30, "batchLimit": 500}'
```

## Bootstrap environment variables

| Variable                   | Purpose                                                                                                     |
| -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`             | PostgreSQL connection string (required; startup exits without it)                                           |
| `PORT` / `HOST`            | HTTP bind address (defaults to `0.0.0.0:7420`)                                                              |
| `TEST_ENGINE_INGEST_TOKEN` | Bearer token required on `POST /api/ingest/run` and `/api/ingest/eval` (required; startup exits without it) |
