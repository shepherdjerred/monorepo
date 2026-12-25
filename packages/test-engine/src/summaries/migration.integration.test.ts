import { expect, it } from "vitest";
import { provisionTestDatabase } from "@shepherdjerred/test-engine/postgres-test-database.ts";

const MIGRATION = "20261225110000_execution_summaries";

it("adds the summaries without holding up uploads behind a slow page query", async () => {
  const { prisma, migrate, teardown } = await provisionTestDatabase();
  try {
    // Back to what the previous release has.
    await prisma.$executeRaw`DROP TABLE run_workspace_stats, test_day_stats`;
    await prisma.$executeRaw`
      ALTER TABLE test_runs DROP COLUMN summarised_ingest_at,
        DROP COLUMN summarised_day`;
    await prisma.$executeRaw`
      DELETE FROM _prisma_migrations WHERE migration_name = ${MIGRATION}`;

    let pageFinished = false;
    const readSlowPage = async () => {
      await prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT COUNT(*)::int FROM test_runs`;
          await tx.$executeRaw`SELECT pg_sleep(12)`;
        },
        { timeout: 30_000 },
      );
      pageFinished = true;
    };
    const page = readSlowPage();
    const migration = migrate();

    await expect
      .poll(
        () => prisma.$queryRaw`
          SELECT 1 AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND query LIKE '%CREATE TABLE "run_workspace_stats"%'`,
        { timeout: 10_000, interval: 50 },
      )
      .toHaveLength(1);
    // The previous release's upload arrives while the migration is waiting.
    await prisma.$executeRaw`
      INSERT INTO test_runs (id, pipeline_number, workflow, commit_sha, branch,
        event, status, duration_ms, started_at)
      VALUES ('waiting', 1, 'verify', 'sha', 'main', 'push', 'passed', 1, NOW())`;
    expect(pageFinished).toBe(false);

    await Promise.all([page, migration]);
    const runs = await prisma.testRun.findMany();
    expect(runs.map((run) => run.summarisedIngestAt)).toEqual([null]);
  } finally {
    await teardown();
  }
});
