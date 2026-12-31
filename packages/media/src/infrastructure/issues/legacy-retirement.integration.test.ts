import { expect, test } from "vitest";
import { startMediaTestPostgres } from "#testing/postgres.ts";

test("legacy retirement requires empty tables and retains active Support snapshots", async () => {
  const pg = await startMediaTestPostgres();
  try {
    pg.applyMigration("20261221001300_wave5_2_media_issues");
    const { database } = pg;
    const reporter = await database.mediaUser.create({
      data: {
        plexAccountId: "synthetic-legacy-reporter",
        displayName: "Synthetic reporter",
        role: "member",
      },
    });
    const media = await database.mediaItem.create({
      data: { kind: "movie", title: "Example Feature" },
    });
    const report = await database.mediaSupportReport.create({
      data: {
        id: "active-report",
        requesterId: reporter.id,
        requestId: "synthetic-request",
        requestHash: "synthetic-hash",
        caseId: "SUP-23",
        payload: { category: "Quality" },
        snapshot: { schemaVersion: 1, target: media.id },
      },
    });
    await database.$executeRaw`
      INSERT INTO "MediaIssue"
        ("id", "mediaId", "reporterUserId", "category", "description", "snapshot", "updatedAt")
      VALUES ('legacy-issue', ${media.id}, ${reporter.id}, 'quality', 'Synthetic legacy report', '{}', now())
    `;
    await database.$executeRaw`
      INSERT INTO "MediaIssueEvent" ("id", "issueId", "kind")
      VALUES ('legacy-event', 'legacy-issue', 'created')
    `;

    const migration = "20261231000100_drop_empty_legacy_media_issues";
    expect(() => pg.applyMigration(migration)).toThrow(
      "Media legacy issue history must be reconciled before retirement",
    );
    expect(await database.$queryRaw`SELECT id FROM "MediaIssue"`).toEqual([
      { id: "legacy-issue" },
    ]);
    expect(await database.$queryRaw`SELECT id FROM "MediaIssueEvent"`).toEqual([
      { id: "legacy-event" },
    ]);
    await database.$executeRaw`DELETE FROM "MediaIssueEvent" WHERE id = 'legacy-event'`;
    await database.$executeRaw`DELETE FROM "MediaIssue" WHERE id = 'legacy-issue'`;

    pg.applyMigration(migration);
    expect(
      await database.$queryRaw`
        SELECT to_regclass('"MediaIssue"')::text AS issue,
               to_regclass('"MediaIssueEvent"')::text AS event
      `,
    ).toEqual([{ issue: null, event: null }]);
    expect(
      await database.mediaSupportReport.findUniqueOrThrow({
        where: { id: report.id },
      }),
    ).toEqual(report);
  } finally {
    await pg.close();
  }
}, 60_000);
