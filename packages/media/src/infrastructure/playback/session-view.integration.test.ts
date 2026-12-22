import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { upsertPlexBinding } from "#infrastructure/plex-binding/store.ts";
import { PrismaPlaybackHistory } from "./service.ts";

let postgres: Awaited<ReturnType<typeof startMediaTestPostgres>>;
beforeAll(async () => {
  postgres = await startMediaTestPostgres();
});
afterAll(async () => {
  await postgres.close();
});

const SECTION = "1";
const artwork = { posterPath: "/poster.jpg", backdropPath: "/backdrop.jpg" };
const SERIES = "Severance";

function titleLinks(items: readonly { title: string; media: unknown }[]) {
  return new Map(items.map((item) => [item.title, item.media]));
}

/** One series whose two episodes Plex holds, and three plays: both episodes and an unclaimed key. */
async function fixture() {
  const db = postgres.database;
  const server = `fixture-server-${crypto.randomUUID()}`;
  const series = await db.mediaItem.create({
    data: {
      kind: "series",
      title: SERIES,
      externalIds: { plexSectionId: SECTION },
      ...artwork,
    },
  });
  const seriesId = series.id;
  const episodes = await Promise.all(
    [1, 2].map((episodeNumber) =>
      db.mediaItem.create({
        data: {
          kind: "episode",
          title: `Episode ${String(episodeNumber)}`,
          parentId: seriesId,
          seasonNumber: 1,
          episodeNumber,
        },
      }),
    ),
  );
  const bound = await Promise.all(
    episodes.map((episode, index) =>
      upsertPlexBinding(db, {
        mediaId: episode.id,
        serverMachineId: server,
        sectionKey: SECTION,
        ratingKey: String(100 + index),
        filePath: `/data/tv/S01E0${String(index + 1)}.mkv`,
      }),
    ),
  );
  const owner = await db.mediaUser.create({
    data: {
      plexAccountId: crypto.randomUUID(),
      displayName: "Owner",
      role: "owner",
    },
  });
  const member = await db.mediaUser.create({
    data: { plexAccountId: crypto.randomUUID(), displayName: "Member" },
  });
  const access = (userId: string, sectionId = SECTION) =>
    db.plexIdentityMapping.upsert({
      where: { userId },
      create: {
        userId,
        serverMachineId: server,
        kind: "shared",
        verifiedAt: new Date(),
        permittedSectionIds: [sectionId],
        permittedMediaKinds: ["series"],
      },
      update: { permittedSectionIds: [sectionId], verifiedAt: new Date() },
    });
  await access(owner.id);
  await access(member.id);
  const now = new Date();
  const plays = [...bound.map((row) => row.ratingKey), "unclaimed"];
  await db.playbackSession.createMany({
    data: plays.map((ratingKey, index) => ({
      serverMachineId: server,
      serverAccountId: "account",
      userId: member.id,
      ratingKey,
      title: `Play ${ratingKey}`,
      mediaType: "episode",
      platform: "tvOS",
      playerId: "player",
      decision: "direct_play",
      startedAt: new Date(now.getTime() - (index + 1) * 600_000),
      stoppedAt: new Date(now.getTime() - (index + 1) * 600_000 + 300_000),
      lastSeenAt: new Date(now.getTime() - (index + 1) * 600_000 + 300_000),
      durationMs: 300_000,
      watchedMs: 300_000,
      state: "stopped",
      source: "plex",
    })),
  });
  const expected = new Map<string, unknown>(
    bound.map((row) => {
      const episode = episodes.find((item) => item.id === row.mediaId);
      if (episode === undefined) throw new Error("Episode fixture missing");
      return [
        `Play ${row.ratingKey}`,
        {
          id: episode.id,
          rootMediaId: seriesId,
          rootTitle: SERIES,
          kind: "episode",
          title: episode.title,
          artwork,
        },
      ];
    }),
  );
  expected.set("Play unclaimed", null);
  const service = new PrismaPlaybackHistory(
    db,
    { serverMachineId: server, sections: { series: SECTION } },
    () => now,
  );
  return {
    db,
    server,
    owner,
    member,
    access,
    now,
    service,
    expected,
    links: titleLinks,
  };
}

describe("playback title links", () => {
  it("links each play to the title Plex holds and leaves an unclaimed play unlinked", async () => {
    const f = await fixture();
    const own = await f.service.history(f.member, { limit: 50 });
    expect(f.links(own.items)).toEqual(f.expected);
    const household = await f.service.history(f.owner, { limit: 50 });
    expect(f.links(household.items)).toEqual(f.expected);
  });

  it("links what is playing now", async () => {
    const f = await fixture();
    await f.db.playbackCollector.create({
      data: { serverMachineId: f.server, observedAt: f.now },
    });
    await f.db.playbackSession.updateMany({
      where: { serverMachineId: f.server },
      data: { state: "playing", stoppedAt: null },
    });
    const playing = await f.service.nowPlaying(f.member);
    expect(playing.stale).toBe(false);
    expect(f.links(playing.items)).toEqual(f.expected);
  });

  it("withholds every title from a reader outside the title's Plex section", async () => {
    const f = await fixture();
    await f.access(f.member.id, "2");
    const own = await f.service.history(f.member, { limit: 50 });
    expect(own.items.map((item) => item.media)).toEqual([null, null, null]);
    // The owner's own access, not the player's, decides what the owner is linked to.
    const household = await f.service.history(f.owner, { limit: 50 });
    expect(f.links(household.items)).toEqual(f.expected);
  });

  it("still returns plays, without titles, while the reader's Plex access is stale or missing", async () => {
    const f = await fixture();
    await f.db.plexIdentityMapping.update({
      where: { userId: f.member.id },
      data: { verifiedAt: new Date(Date.now() - 600_000) },
    });
    const stale = await f.service.history(f.member, { limit: 50 });
    expect(stale.items.map((item) => item.media)).toEqual([null, null, null]);
    await f.db.plexIdentityMapping.delete({ where: { userId: f.member.id } });
    const unmapped = await f.service.history(f.member, { limit: 50 });
    expect(unmapped.items.map((item) => item.media)).toEqual([
      null,
      null,
      null,
    ]);
  });

  it("does not follow another server's claim on the same rating key", async () => {
    // Both fixtures claim the same rating keys, each on its own server.
    const f = await fixture();
    const other = await fixture();
    expect([...f.expected.keys()]).toEqual([...other.expected.keys()]);
    expect(f.expected).not.toEqual(other.expected);
    const own = await f.service.history(f.member, { limit: 50 });
    expect(f.links(own.items)).toEqual(f.expected);
    const others = await other.service.history(other.member, { limit: 50 });
    expect(other.links(others.items)).toEqual(other.expected);
  });
});
