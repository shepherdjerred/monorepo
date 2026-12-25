import { expect, test } from "vitest";
import { readdir } from "node:fs/promises";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { createDatabase } from "#infrastructure/database.ts";
import { PrismaPlaybackCollector } from "#infrastructure/playback/collector.ts";
import {
  PLAYBACK_INTERRUPTION_HOLD_MS,
  playbackCollectionGap,
  playbackHoldUntil,
} from "#domain/household/playback.ts";

test("household migration keeps existing library without manufacturing permanent requester interests", async () => {
  const cluster = await startMediaTestPostgres({
    migrationCeiling: "20261017002300_plex_association_binding",
  });
  const db = cluster.database;
  let current: ReturnType<typeof createDatabase> | undefined;
  try {
    // Initialize the strict historical client at its actual pre-monitoring
    // boundary, then advance SQL to the exact pre-household schema. The old
    // client never reads or writes later implicit defaults.
    const migrations = await readdir(
      `${import.meta.dir}/../../../prisma/migrations`,
    );
    for (const name of migrations
      .filter(
        (candidate) =>
          candidate > "20261017002300_plex_association_binding" &&
          candidate <= "20261017005900_movie_inventory_parent",
      )
      .sort())
      cluster.applyMigration(name);
    // The pre-household client deliberately has none of the new implicit fields.
    const owner = await db.mediaUser.create({
      data: {
        plexAccountId: crypto.randomUUID(),
        displayName: "Owner",
        role: "owner",
      },
    });
    const series = await db.mediaItem.create({
      data: { kind: "series", title: "Existing favourite" },
      select: { id: true },
    });
    const episode = await db.mediaItem.create({
      data: {
        kind: "episode",
        title: "Existing episode",
        parentId: series.id,
        airDate: new Date("2026-01-02T00:00:00.000Z"),
      },
      select: { id: true },
    });
    await db.$executeRaw`
      INSERT INTO "MediaIntent" ("mediaId", "updatedAt")
      VALUES (${series.id}, NOW()), (${episode.id}, NOW())
    `;
    await db.$executeRaw`
      INSERT INTO "MediaRequest" ("id", "userId", "mediaId", "updatedAt")
      VALUES (${crypto.randomUUID()}, ${owner.id}, ${series.id}, NOW())
    `;
    await db.retentionHold.create({
      data: { userId: owner.id, mediaId: series.id, isPin: true },
    });
    cluster.applyMigration("20261114000100_household_library");
    current = createDatabase(cluster.url);
    const targets = await current.mediaIntent.findMany({
      where: { mediaId: { in: [series.id, episode.id] } },
      select: { libraryKeep: true, libraryPolicyExplicit: true },
    });
    expect(targets).toHaveLength(2);
    expect(
      targets.every(
        (target) => target.libraryKeep && !target.libraryPolicyExplicit,
      ),
    ).toBe(true);
    expect(
      await current.mediaRequest.findFirstOrThrow({
        where: { mediaId: series.id },
        select: { keepingPolicy: true, interestState: true },
      }),
    ).toMatchObject({ keepingPolicy: "temporary", interestState: "following" });
    expect(
      await current.retentionHold.findFirstOrThrow({
        where: { mediaId: series.id },
      }),
    ).toMatchObject({ isPin: true, until: null });
    expect(
      await current.mediaReleaseDate.findUniqueOrThrow({
        where: { id: `episode:${episode.id}` },
      }),
    ).toMatchObject({ kind: "episode", date: "2026-01-02", precision: "day" });
    // The current client writes every current MediaItem column, so new rows
    // need the rest of the committed schema, not only the household boundary.
    for (const name of migrations
      .filter(
        (candidate) =>
          /^\d{14}_/u.test(candidate) &&
          candidate > "20261114000100_household_library",
      )
      .sort())
      cluster.applyMigration(name);
    const fresh = await current.mediaItem.create({
      data: { kind: "movie", title: "New temporary movie" },
    });
    expect(
      await current.mediaIntent.create({ data: { mediaId: fresh.id } }),
    ).toMatchObject({ libraryKeep: false, libraryPolicyExplicit: false });
    expect(
      await current.mediaRequest.create({
        data: { mediaId: fresh.id, userId: owner.id },
        select: { keepingPolicy: true, interestState: true },
      }),
    ).toMatchObject({ keepingPolicy: "temporary", interestState: "following" });
  } finally {
    if (current !== undefined) await current.$disconnect();
    await cluster.close();
  }
}, 60_000);

/** Applies every migration before the hold, then the hold itself on demand. */
async function beforePlaybackHold() {
  const cluster = await startMediaTestPostgres({
    migrationCeiling: "20261017002300_plex_association_binding",
  });
  const current = createDatabase(cluster.url);
  const added = "20261225000100_playback_rejections";
  const migrations = await readdir(
    `${import.meta.dir}/../../../prisma/migrations`,
  );
  for (const name of migrations
    .filter(
      (candidate) =>
        /^\d{14}_/u.test(candidate) &&
        candidate > "20261017002300_plex_association_binding" &&
        candidate < added,
    )
    .sort())
    cluster.applyMigration(name);
  return {
    current,
    migrate: () => {
      cluster.applyMigration(added);
    },
    close: async () => {
      await current.$disconnect();
      await cluster.close();
    },
  };
}

test.each([
  { playback: "recovered hours earlier", minutesSinceLastRun: 1 },
  { playback: "is still failing", minutesSinceLastRun: 90 },
])(
  "the migration holds lost-interest removals for seven days when playback $playback",
  async ({ playback, minutesSinceLastRun }) => {
    const f = await beforePlaybackHold();
    const serverMachineId = "server";
    const where = { serverMachineId };
    try {
      // Without the new columns nothing records that an outage ever happened.
      const observedAt = new Date(Date.now() - minutesSinceLastRun * 60_000);
      await f.current.$executeRaw`
        INSERT INTO "PlaybackCollector" ("serverMachineId", "collectionStartedAt", "observedAt")
        VALUES (${serverMachineId}, '2026-12-01', ${observedAt})
      `;
      const before = Date.now();
      f.migrate();
      const migrated = await f.current.playbackCollector.findUniqueOrThrow({
        where,
      });
      expect(migrated).toMatchObject({ rejectedAt: null, rejectedSessions: 0 });
      const { resumedAt } = migrated;
      if (resumedAt === null) throw new Error("The migration set no hold");
      expect(resumedAt.getTime()).toBeGreaterThanOrEqual(before - 1000);
      expect(resumedAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);

      const firstRun = new Date(resumedAt.getTime() + 60_000);
      let now = firstRun;
      const collector = new PrismaPlaybackCollector(
        f.current,
        { sessions: () => Promise.resolve([]) },
        serverMachineId,
        () => now,
      );
      await collector.reconcile();
      now = new Date(firstRun.getTime() + 60_000);
      await collector.reconcile();
      const after = await f.current.playbackCollector.findUniqueOrThrow({
        where,
      });
      // Good runs never shorten the hold; a real gap moves it to the first one.
      const holdStart = playback === "is still failing" ? firstRun : resumedAt;
      expect(after).toMatchObject({ observedAt: now, resumedAt: holdStart });
      const end = new Date(holdStart.getTime() + PLAYBACK_INTERRUPTION_HOLD_MS);
      expect(playbackHoldUntil(after, now)).toEqual(end);
      const running = { ...after, observedAt: end };
      expect(playbackCollectionGap(running, end)).toBe("resumed");
      expect(
        playbackCollectionGap(running, new Date(end.getTime() + 1)),
      ).toBeNull();
    } finally {
      await f.close();
    }
  },
  60_000,
);
