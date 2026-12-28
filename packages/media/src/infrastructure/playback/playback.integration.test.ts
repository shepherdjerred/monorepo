import {
  PLAYBACK_INTERRUPTION_HOLD_MS,
  playbackHoldUntil,
} from "#domain/household/playback.ts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { PrismaPlaybackHistory } from "./service.ts";
import { PrismaPlaybackCollector } from "./collector.ts";
import {
  ImportPlaybackHistorySchema,
  PlaybackTimelineQuerySchema,
} from "#shared/household/playback.ts";
import {
  PlexHistoricalViewImportSchema,
  type PlexHistoricalViewImport,
  type PlexHistoricalViewQuery,
} from "#shared/household/plex-history.ts";
import type { MediaActor } from "#application/auth.ts";
import {
  importPlexHistoricalViews,
  listPlexHistoricalViews,
} from "./plex-history.ts";
import {
  PlexPlaybackClient,
  type PlexPlaybackPoll,
  type PlexPlaybackSession,
} from "#integrations/plex-playback.ts";
import { snapshotHash } from "#shared/encoding/hash.ts";

let postgres: Awaited<ReturnType<typeof startMediaTestPostgres>>;
beforeAll(async () => {
  postgres = await startMediaTestPostgres();
});
afterAll(async () => {
  await postgres.close();
});

async function fixture() {
  const db = postgres.database;
  const server = crypto.randomUUID();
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
  const time = { now: new Date("2026-11-14T12:00:00Z") };
  const quiescedAt = new Date(time.now.getTime() - 10_000);
  const service = new PrismaPlaybackHistory(
    db,
    { serverMachineId: server },
    () => time.now,
    () =>
      Promise.resolve({
        capturedAt: quiescedAt,
        expiresAt: new Date(time.now.getTime() + 60_000),
        inventoryDigest: "actual-fixture-inventory",
      }),
  );
  const end = Math.floor(time.now.getTime() / 1000) - 100;
  const input = ImportPlaybackHistorySchema.parse({
    sourceInstanceId: server,
    serverMachineId: server,
    through: new Date(time.now.getTime() - 5000).toISOString(),
    rows: [
      {
        id: "1",
        user_id: "123",
        rating_key: "42",
        started: end - 300,
        stopped: end,
        duration: 250,
        percent_complete: 86,
        full_title: "Historical title",
        grandparent_title: null,
        media_type: "movie",
        platform: "tvOS",
        player: "Apple TV",
        transcode_decision: "direct_play",
      },
      {
        id: "2",
        user_id: "unmapped",
        rating_key: "43",
        started: end - 300,
        stopped: end,
        duration: 200,
        percent_complete: 40,
        full_title: "Unmapped title",
        grandparent_title: null,
        media_type: "movie",
        platform: "Web",
        player: "Browser",
        transcode_decision: "transcode",
      },
    ],
    userBindings: [
      {
        sourceUserId: "123",
        userId: member.id,
        plexAccountId: member.plexAccountId,
      },
    ],
  });
  const seal = async () => {
    const checkpoint = await db.playbackCollector.findUniqueOrThrow({
      where: { serverMachineId: server },
    });
    return service.sealHandoff(owner, {
      sourceInstanceId: server,
      through: input.through,
      expectedVersion: checkpoint.version,
      expectedSessions: input.rows.length,
      snapshotDigest: snapshotHash(
        input.rows
          .map((row) => ({ id: row.id, sha256: snapshotHash(row) }))
          .sort((left, right) =>
            left.id.localeCompare(right.id, "en", { numeric: false }),
          ),
      ),
      quiescenceCapturedAt: quiescedAt.toISOString(),
      inventoryDigest: "actual-fixture-inventory",
    });
  };
  return { db, server, owner, member, time, service, input, seal };
}

describe("Unified playback timeline", () => {
  it("pages timed sessions and Plex views together, within the current actor and filters", async () => {
    const f = await fixture();
    await f.service.importHistory(f.owner, f.input);
    const history = await f.service.history(f.member, { limit: 1 });
    const sameTime = history.items[0]?.startedAt;
    expect(sameTime).toBeDefined();
    await f.db.plexIdentityMapping.create({
      data: {
        userId: f.member.id,
        kind: "independent",
        serverMachineId: f.server,
        serverAccountId: "123",
        verifiedAt: f.time.now,
      },
    });
    const marker = {
      source: "view",
      sourceViewId: 29,
      serverAccountId: "123",
      sectionId: "7",
      kind: "episode",
      title: "Removed episode",
      guid: "plex://episode/removed",
      seriesTitle: "Removed series",
      seriesGuid: "plex://show/removed",
      seasonNumber: 1,
      episodeNumber: 2,
      viewedAt: sameTime,
      originallyAvailableAt: null,
      viewType: 1,
      viewCount: null,
    };
    const input = PlexHistoricalViewImportSchema.parse({
      serverMachineId: f.server,
      rows: [
        marker,
        { ...marker, sourceViewId: 30, serverAccountId: "9" },
        {
          ...marker,
          source: "last_watched",
          sourceViewId: 30,
          viewType: null,
          viewCount: 1,
        },
      ],
    });
    await importPlexHistoricalViews(f.db, f.owner, f.server, input);
    const timeline = (
      actor: MediaActor,
      filters: Record<string, string | number | null | undefined> = {},
    ) =>
      f.service.timeline(
        actor,
        PlaybackTimelineQuerySchema.parse({
          view: "timeline",
          limit: 1,
          ...filters,
        }),
      );
    const session = await timeline(f.member);
    expect(session.items).toMatchObject([
      {
        kind: "session",
        session: { title: "Historical title", source: "tautulli" },
      },
    ]);
    const view = await timeline(f.member, { cursor: session.nextCursor });
    expect(view.items).toEqual([
      {
        kind: "plex_view",
        id: "view:29",
        source: "view",
        mediaKind: "episode",
        title: "Removed episode",
        seriesTitle: "Removed series",
        seasonNumber: 1,
        episodeNumber: 2,
        viewedAt: sameTime,
        userName: "Member",
        posterPath: null,
        href: null,
        catalog: null,
      },
    ]);
    expect(await timeline(f.member, { cursor: view.nextCursor })).toMatchObject(
      {
        items: [{ kind: "plex_view", id: "last_watched:30" }],
        nextCursor: null,
      },
    );
    await expect(
      timeline(f.member, { cursor: "view:30" }),
    ).rejects.toMatchObject({ code: "invalid_cursor" });
    await expect(
      timeline(f.member, { userId: f.owner.id }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      timeline(f.member, { cursor: session.nextCursor, source: "plex" }),
    ).rejects.toMatchObject({ code: "invalid_cursor" });
    expect(
      await timeline(f.owner, { search: "removed SERIES", source: "plex" }),
    ).toMatchObject({
      items: [{ kind: "plex_view", id: "view:30", userName: null }],
    });
    expect(
      await timeline(f.owner, {
        search: "removed SERIES",
        userId: f.member.id,
      }),
    ).toMatchObject({
      items: [{ kind: "plex_view", id: "view:29", userName: "Member" }],
    });
    expect(await timeline(f.owner, { to: sameTime })).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(
      await f.service.statistics(f.owner, { limit: 20, source: "plex" }),
    ).toMatchObject({ plays: 0, watchedMs: 0 });
    expect(await f.service.statistics(f.owner, { limit: 20 })).toMatchObject({
      plays: 2,
      watchedMs: 450_000,
    });

    await f.db.plexIdentityMapping.update({
      where: { userId: f.member.id },
      data: { userId: f.owner.id },
    });
    expect(
      await timeline(f.owner, { userId: f.owner.id, source: "plex" }),
    ).toEqual({ items: [], nextCursor: null });
    expect(await timeline(f.member, { source: "plex" })).toEqual({
      items: [],
      nextCursor: null,
    });
  });
});

describe("Plex historical views", () => {
  it("retains removed Plex titles privately with stable pagination and no timed play or request changes", async () => {
    const f = await fixture();
    const importViews = (actor: MediaActor, input: PlexHistoricalViewImport) =>
      importPlexHistoricalViews(f.db, actor, f.server, input);
    const listViews = (
      actor: MediaActor,
      query: PlexHistoricalViewQuery = {},
    ) => listPlexHistoricalViews(f.db, actor, f.server, query);
    await f.service.importHistory(f.owner, f.input);
    const marker = {
      source: "view",
      serverAccountId: "123",
      sectionId: "7",
      kind: "movie",
      title: "A film previously removed from Plex",
      guid: "plex://movie/historical-film",
      seriesTitle: null,
      seriesGuid: null,
      seasonNumber: null,
      episodeNumber: null,
      viewedAt: "2025-06-29T07:21:44.000Z",
      originallyAvailableAt: null,
      viewType: 1,
      viewCount: null,
    };
    const input = PlexHistoricalViewImportSchema.parse({
      serverMachineId: f.server,
      rows: [
        ...Array.from({ length: 51 }, (_, index) => ({
          ...marker,
          sourceViewId: index + 1,
        })),
        { ...marker, serverAccountId: "9", sourceViewId: 52 },
        {
          ...marker,
          source: "last_watched",
          sourceViewId: 1,
          title: "",
          viewType: null,
          viewCount: 3,
        },
      ],
    });
    await expect(importViews(f.member, input)).rejects.toMatchObject({
      code: "forbidden",
    });
    await expect(
      importViews(f.owner, {
        ...input,
        serverMachineId: crypto.randomUUID(),
      }),
    ).rejects.toMatchObject({ code: "wrong_server" });
    const counts = await Promise.all([
      importViews(f.owner, input),
      importViews(f.owner, input),
    ]);
    expect(
      counts.map((result) => result.imported).sort((a, b) => a - b),
    ).toEqual([0, 53]);
    expect(await listViews(f.owner)).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(await listViews(f.member)).toEqual({
      items: [],
      nextCursor: null,
    });
    await f.db.plexIdentityMapping.create({
      data: {
        userId: f.member.id,
        kind: "independent",
        serverMachineId: f.server,
        serverAccountId: "123",
        verifiedAt: f.time.now,
      },
    });
    expect(await listViews(f.member)).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(await importViews(f.owner, input)).toEqual({
      imported: 0,
      unchanged: 53,
    });
    const first = await listViews(f.member);
    expect(first.items).toHaveLength(50);
    expect(first.items[0]).toEqual({
      source: "view",
      sourceViewId: 51,
      kind: marker.kind,
      title: marker.title,
      seriesTitle: null,
      seasonNumber: null,
      episodeNumber: null,
      viewedAt: marker.viewedAt,
    });
    expect(first.nextCursor).toBe("view:2");
    const second = await listViews(f.member, {
      cursor: { source: "view", sourceViewId: 2 },
    });
    expect(
      second.items.map((row) => [row.source, row.sourceViewId, row.title]),
    ).toEqual([
      ["view", 1, marker.title],
      ["last_watched", 1, ""],
    ]);
    await expect(
      listViews(f.member, {
        cursor: { source: "view", sourceViewId: 52 },
      }),
    ).rejects.toMatchObject({
      code: "invalid_cursor",
    });
    const incremental = PlexHistoricalViewImportSchema.parse({
      serverMachineId: f.server,
      rows: [
        {
          ...marker,
          sourceViewId: 1,
          title: "Updated title on incremental replay",
        },
        { ...marker, sourceViewId: 53 },
      ],
    });
    expect(await importViews(f.owner, incremental)).toEqual({
      imported: 1,
      unchanged: 1,
    });
    expect(
      await f.db.plexHistoricalView.count({
        where: { serverMachineId: f.server },
      }),
    ).toBe(54);
    const statistics = await f.service.statistics(f.member, { limit: 50 });
    expect(statistics.plays).toBe(1);
    expect(await f.db.watchState.count()).toBe(0);
    expect(
      await f.db.mediaRequest.count({ where: { userId: f.member.id } }),
    ).toBe(0);
    await f.db.mediaUser.update({
      where: { id: f.member.id },
      data: { restricted: true },
    });
    expect(await listViews(f.member)).toEqual({
      items: [],
      nextCursor: null,
    });
    await f.db.plexIdentityMapping.update({
      where: { userId: f.member.id },
      data: { userId: f.owner.id },
    });
    await importViews(f.owner, input);
    expect(await listViews(f.owner)).toEqual({
      items: [],
      nextCursor: null,
    });
  });
});

function liveSession(): PlexPlaybackSession {
  return {
    sessionId: "actual-plex-session",
    serverAccountId: "123",
    ratingKey: "live",
    title: "Live title",
    seriesTitle: null,
    mediaType: "movie",
    platform: "tvOS",
    playerId: "player",
    state: "playing",
    durationMs: 1_000_000,
    progressMs: 0,
    decision: "direct_play",
  };
}

async function liveFixture() {
  const f = await fixture();
  await f.service.importHistory(f.owner, f.input);
  await f.seal();
  const session = liveSession();
  const bind = (userId: string) =>
    f.db.plexIdentityMapping.create({
      data: {
        userId,
        serverMachineId: f.server,
        serverAccountId: session.serverAccountId,
        kind: "shared",
        verifiedAt: f.time.now,
      },
    });
  await bind(f.member.id);
  const collector = new PrismaPlaybackCollector(
    f.db,
    { sessions: () => Promise.resolve([session]) },
    f.server,
    () => f.time.now,
  );
  const sample = (state: PlexPlaybackSession["state"] = "playing") => {
    f.time.now = new Date(f.time.now.getTime() + 60_000);
    session.state = state;
    session.progressMs += 60_000;
    return collector.reconcile();
  };
  return { ...f, bind, collector, session, sample };
}

describe("historical playback isolation and handoff", () => {
  it("imports once, preserves unmapped sessions privately, and never changes current watched state", async () => {
    const f = await fixture();
    expect(await f.service.importHistory(f.owner, f.input)).toEqual({
      imported: 2,
      unchanged: 0,
    });
    expect(await f.service.importHistory(f.owner, f.input)).toEqual({
      imported: 0,
      unchanged: 2,
    });
    const ownerHistory = await f.service.history(f.owner, { limit: 50 });
    const ownHistory = await f.service.history(f.member, { limit: 50 });
    expect(ownerHistory.items).toHaveLength(2);
    expect(ownHistory.items.map((row) => row.title)).toEqual([
      "Historical title",
    ]);
    const statistics = await f.service.statistics(f.member, { limit: 50 });
    expect(statistics.plays).toBe(1);
    expect(await f.db.watchState.count()).toBe(0);
    expect(
      await f.db.playbackSession.count({
        where: {
          serverMachineId: f.server,
          meaningfulProgressAt: { not: null },
        },
      }),
    ).toBe(0);
    await f.db.mediaUser.update({
      where: { id: f.member.id },
      data: { restricted: true },
    });
    const restrictedHistory = await f.service.history(f.member, { limit: 50 });
    expect(restrictedHistory.items).toHaveLength(1);
    await expect(
      f.service.history(f.member, { limit: 50, userId: f.owner.id }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await f.db.mediaUser.update({
      where: { id: f.owner.id },
      data: { role: "member" },
    });
    const demotedHistory = await f.service.history(f.owner, { limit: 50 });
    expect(demotedHistory.items).toHaveLength(0);
    await expect(
      f.service.importHistory(f.owner, f.input),
    ).rejects.toMatchObject({ code: "forbidden" });
  });

  it("rejects changed source payload and seals the exact reviewed final session set", async () => {
    const f = await fixture();
    await f.service.importHistory(f.owner, f.input);
    const first = f.input.rows[0];
    if (first === undefined) throw new Error("Fixture row missing");
    await expect(
      f.service.importHistory(f.owner, {
        ...f.input,
        rows: [{ ...first, percent_complete: 87 }],
      }),
    ).rejects.toMatchObject({ code: "history_changed" });
    const sealed = await f.seal();
    expect(sealed.collectionStartedAt).toBe(f.time.now.toISOString());
    await expect(
      f.service.importHistory(f.owner, {
        ...f.input,
        rows: [{ ...first, id: "3" }],
      }),
    ).rejects.toMatchObject({ code: "history_sealed" });
    expect(await f.service.importHistory(f.owner, f.input)).toEqual({
      imported: 0,
      unchanged: 2,
    });
  });

  it("requires a sealed handoff and counts only fresh measured playing intervals", async () => {
    const f = await fixture();
    let sessions: PlexPlaybackSession[] = [liveSession()];
    const collector = new PrismaPlaybackCollector(
      f.db,
      { sessions: () => Promise.resolve(sessions) },
      f.server,
      () => f.time.now,
    );
    expect(await collector.reconcile()).toEqual({
      observed: 0,
      completed: 0,
      rejections: [],
    });
    expect(
      await f.db.playbackSession.count({
        where: { serverMachineId: f.server },
      }),
    ).toBe(0);
    await f.service.importHistory(f.owner, f.input);
    await f.seal();
    await f.db.plexIdentityMapping.create({
      data: {
        userId: f.member.id,
        serverMachineId: f.server,
        serverAccountId: "123",
        kind: "shared",
        verifiedAt: f.time.now,
      },
    });
    await collector.reconcile();
    const session = sessions[0];
    if (session === undefined) throw new Error("Live fixture missing");
    for (const offset of [60_000, 120_000]) {
      f.time.now = new Date(f.time.now.getTime() + 60_000);
      sessions = [{ ...session, progressMs: offset }];
      await collector.reconcile();
      await collector.reconcile();
    }
    f.time.now = new Date(f.time.now.getTime() + 60_000);
    sessions = [{ ...session, progressMs: 120_000, state: "paused" }];
    await collector.reconcile();
    sessions = [];
    f.time.now = new Date(f.time.now.getTime() + 60_000);
    await collector.reconcile();
    const live = await f.db.playbackSession.findFirstOrThrow({
      where: { serverMachineId: f.server, source: "plex" },
    });
    expect(live.watchedMs).toBe(120_000);
    expect(live.stoppedAt?.getTime()).toBe(f.time.now.getTime() - 60_000);
    expect(live.meaningfulProgressAt?.getTime()).toBe(
      f.time.now.getTime() - 120_000,
    );
    const history = await f.service.history(f.member, { limit: 50 });
    expect(history.items).toHaveLength(2);
  });
});

describe("live playback observation boundaries", () => {
  it("keeps a live session private when its Plex profile changes owners mid-play", async () => {
    const f = await liveFixture();
    await f.collector.reconcile();
    await f.sample();
    await f.sample();
    const next = await f.db.mediaUser.create({
      data: { plexAccountId: crypto.randomUUID(), displayName: "New viewer" },
    });
    await f.db.plexIdentityMapping.update({
      where: { userId: f.member.id },
      data: { serverAccountId: "other-profile" },
    });
    await f.bind(next.id);
    await f.sample();
    await f.sample();
    expect(await f.service.nowPlaying(next)).toMatchObject({ items: [] });
    expect(await f.service.nowPlaying(f.owner)).toMatchObject({
      items: [{ title: f.session.title, userId: null, userName: null }],
    });
    expect(
      await f.collector.lastMeaningfulProgress(next.id, [f.session.ratingKey]),
    ).toBeNull();
    await f.sample("stopped");
    const query = { limit: 50, source: "plex" as const };
    expect(await f.service.history(next, query)).toMatchObject({ items: [] });
    expect(await f.service.statistics(next, query)).toMatchObject({ plays: 0 });
    expect(await f.service.statistics(f.owner, query)).toMatchObject({
      plays: 1,
      watchedMs: 240_000,
    });
  });

  it("records an explicit Plex stop once without crediting unobserved watch time", async () => {
    const f = await liveFixture();
    await f.collector.reconcile();
    await f.sample();
    await f.sample();
    expect(await f.sample("stopped")).toEqual({
      observed: 1,
      completed: 1,
      rejections: [],
    });
    const stopped = f.time.now.toISOString();
    expect(await f.sample("stopped")).toEqual({
      observed: 1,
      completed: 0,
      rejections: [],
    });
    expect(
      await f.service.history(f.member, { limit: 50, source: "plex" }),
    ).toMatchObject({
      items: [
        {
          state: "stopped",
          stoppedAt: stopped,
          lastSeenAt: stopped,
          watchedMs: 120_000,
        },
      ],
    });
  });

  it("does not let a delayed empty response close a newer live observation", async () => {
    const f = await liveFixture();
    const late = Promise.withResolvers<PlexPlaybackSession[]>();
    const delayed = new PrismaPlaybackCollector(
      f.db,
      { sessions: () => late.promise },
      f.server,
      () => f.time.now,
    );
    const earlier = delayed.reconcile();
    await f.sample();
    f.time.now = new Date(f.time.now.getTime() + 2000);
    late.resolve([]);
    expect(await earlier).toEqual({
      observed: 0,
      completed: 0,
      rejections: [],
    });
    expect(await f.service.nowPlaying(f.member)).toMatchObject({
      items: [{ title: f.session.title, state: "playing" }],
    });
  });

  it("excludes an in-flight observation started before the historical handoff", async () => {
    const f = await fixture();
    await f.service.importHistory(f.owner, f.input);
    const late = Promise.withResolvers<PlexPlaybackSession[]>();
    const collector = new PrismaPlaybackCollector(
      f.db,
      { sessions: () => late.promise },
      f.server,
      () => f.time.now,
    );
    const beforeSeal = collector.reconcile();
    f.time.now = new Date(f.time.now.getTime() + 1000);
    await f.seal();
    late.resolve([liveSession()]);
    expect(await beforeSeal).toEqual({
      observed: 0,
      completed: 0,
      rejections: [],
    });
    expect(await f.service.nowPlaying(f.owner)).toEqual({
      observedAt: null,
      stale: true,
      items: [],
    });
  });
});

type LiveFixture = Awaited<ReturnType<typeof liveFixture>>;

/** One poll a minute later, with exactly these sessions playing. */
function poll(f: LiveFixture, sessions: PlexPlaybackSession[]) {
  f.time.now = new Date(f.time.now.getTime() + 60_000);
  return new PrismaPlaybackCollector(
    f.db,
    { sessions: () => Promise.resolve(sessions) },
    f.server,
    () => f.time.now,
  ).reconcile();
}

function recorded(f: LiveFixture) {
  return f.db.playbackSession.findMany({
    where: { serverMachineId: f.server, source: "plex" },
    orderBy: [{ startedAt: "asc" }, { ratingKey: "asc" }],
  });
}

const ACCEPTED = { rejections: [] };
const HELD = { rejections: ["viewer_or_player_changed"] };

function identity(session: PlexPlaybackSession) {
  return {
    serverAccountId: session.serverAccountId,
    playerId: session.playerId,
  };
}

describe("Plex session ids reused by a client", () => {
  it("starts a new session for the next title and keeps each title's own progress", async () => {
    const f = await liveFixture();
    const first = { ...liveSession(), progressMs: 0 };
    await poll(f, [first]);
    await poll(f, [{ ...first, progressMs: 60_000 }]);
    await poll(f, [{ ...first, progressMs: 120_000 }]);
    const next = { ...first, ratingKey: "next", title: "Next title" };
    expect(await poll(f, [{ ...next, progressMs: 125_000 }])).toMatchObject(
      ACCEPTED,
    );
    await poll(f, [{ ...next, progressMs: 185_000 }]);
    expect(await recorded(f)).toMatchObject([
      {
        ratingKey: "live",
        state: "stopped",
        watchedMs: 120_000,
        maxProgressMs: 120_000,
        userId: f.member.id,
      },
      {
        ratingKey: "next",
        state: "playing",
        watchedMs: 60_000,
        maxProgressMs: 185_000,
        meaningfulProgressAt: null,
        userId: f.member.id,
      },
    ]);
  });

  it.each(["another title", "the same title"])(
    "records %s when the id belongs to a session that already ended",
    async (kind) => {
      const f = await liveFixture();
      const first = liveSession();
      await poll(f, [first]);
      await poll(f, []);
      const later =
        kind === "another title" ? { ...first, ratingKey: "next" } : first;
      await poll(f, [later]);
      expect(await poll(f, [{ ...later, progressMs: 60_000 }])).toMatchObject(
        ACCEPTED,
      );
      expect(await recorded(f)).toMatchObject([
        { ratingKey: "live", state: "stopped", watchedMs: 0 },
        { ratingKey: later.ratingKey, state: "playing", watchedMs: 60_000 },
      ]);
    },
  );

  it("never moves progress between accounts that alternate on one id", async () => {
    const f = await liveFixture();
    const other = await f.db.mediaUser.create({
      data: { plexAccountId: crypto.randomUUID(), displayName: "Other" },
    });
    await f.db.plexIdentityMapping.create({
      data: {
        userId: other.id,
        serverMachineId: f.server,
        serverAccountId: "456",
        kind: "shared",
        verifiedAt: f.time.now,
      },
    });
    const member = liveSession();
    const second = { ...member, serverAccountId: "456" };
    const bystander = {
      ...member,
      sessionId: "bystander",
      playerId: "bystander",
      ratingKey: "bystander",
    };
    await poll(f, [member, bystander]);
    let progressMs = 0;
    for (const viewer of [second, member, second])
      for (let sample = 0; sample < 3; sample++) {
        progressMs += 60_000;
        await poll(f, [
          { ...viewer, progressMs },
          { ...bystander, progressMs },
        ]);
        const open = await f.db.playbackSession.findMany({
          where: {
            serverMachineId: f.server,
            state: { not: "stopped" },
            ratingKey: "live",
          },
        });
        expect(open.map((row) => row.serverAccountId)).toEqual([
          viewer.serverAccountId,
        ]);
      }
    const rows = await recorded(f);
    // The minute in which a viewer changes is credited to neither of them.
    expect(
      rows
        .filter((row) => row.ratingKey === "live")
        .map((row) => [row.serverAccountId, row.userId, row.watchedMs]),
    ).toEqual([
      ["123", f.member.id, 0],
      ["456", other.id, 120_000],
      ["123", f.member.id, 120_000],
      ["456", other.id, 120_000],
    ]);
    expect(rows.find((row) => row.ratingKey === "bystander")).toMatchObject({
      userId: f.member.id,
      watchedMs: 540_000,
    });
  });
});

describe("playback evidence that holds expiry", () => {
  it.each([
    { change: "account", changed: { serverAccountId: "456" } },
    { change: "player", changed: { playerId: "second-player" } },
  ])(
    "records every play but holds expiry while the $change changes on each run",
    async ({ changed }) => {
      const f = await liveFixture();
      const member = liveSession();
      const second = { ...member, ...changed };
      expect(await poll(f, [member])).toMatchObject(ACCEPTED);
      expect(await poll(f, [second])).toMatchObject(HELD);
      const collector = () =>
        f.db.playbackCollector.findUniqueOrThrow({
          where: { serverMachineId: f.server },
        });
      expect(await collector()).toMatchObject({
        rejectedAt: f.time.now,
        resumedAt: null,
      });
      expect(await poll(f, [member])).toMatchObject(HELD);
      expect(await recorded(f)).toMatchObject([
        { ...identity(member), state: "stopped", watchedMs: 0 },
        { ...identity(second), state: "stopped", watchedMs: 0 },
        { ...identity(member), state: "playing", watchedMs: 0 },
      ]);
      expect(await collector()).toMatchObject({
        rejectedAt: f.time.now,
        resumedAt: f.time.now,
      });
    },
  );

  it.each([60_000, 120_000])(
    "holds for ten minutes when a viewer changes player after %i ms of credit",
    async (watchedMs) => {
      const f = await liveFixture();
      const first = liveSession();
      for (let progressMs = 0; progressMs <= watchedMs; progressMs += 60_000)
        await poll(f, [{ ...first, progressMs }]);
      const moved = {
        ...first,
        playerId: "second-player",
        progressMs: watchedMs + 60_000,
      };
      expect(await poll(f, [moved])).toMatchObject(HELD);
      const movedAt = f.time.now;
      expect(await poll(f, [{ ...moved, state: "stopped" }])).toMatchObject(
        ACCEPTED,
      );
      expect(await recorded(f)).toMatchObject([
        { ...identity(first), state: "stopped", watchedMs },
        { ...identity(moved), state: "stopped", watchedMs: 0 },
      ]);
      expect(
        await f.db.playbackCollector.findUniqueOrThrow({
          where: { serverMachineId: f.server },
        }),
      ).toMatchObject({ rejectedAt: movedAt, resumedAt: null });
    },
  );

  it("holds for seven days after two player changes within ten minutes, even with credit", async () => {
    const f = await liveFixture();
    const first = liveSession();
    const second = { ...first, playerId: "second-player" };
    let progressMs = 0;
    for (const session of [first, second, first])
      for (let sample = 0; sample < 3; sample++) {
        await poll(f, [{ ...session, progressMs }]);
        progressMs += 60_000;
      }
    expect(await recorded(f)).toMatchObject([
      { ...identity(first), watchedMs: 120_000 },
      { ...identity(second), watchedMs: 120_000 },
      { ...identity(first), watchedMs: 120_000 },
    ]);
    // The second change was the seventh of the nine polls.
    const changedAt = new Date(f.time.now.getTime() - 2 * 60_000);
    const collector = await f.db.playbackCollector.findUniqueOrThrow({
      where: { serverMachineId: f.server },
    });
    expect(collector).toMatchObject({
      rejectedAt: changedAt,
      resumedAt: changedAt,
    });
    expect(playbackHoldUntil(collector, f.time.now)).toEqual(
      new Date(changedAt.getTime() + PLAYBACK_INTERRUPTION_HOLD_MS),
    );
  });

  it("holds after repeated rejections or an outage, and keeps that evidence after a good run", async () => {
    const f = await liveFixture();
    const collector = () =>
      f.db.playbackCollector.findUniqueOrThrow({
        where: { serverMachineId: f.server },
      });
    const member = liveSession();
    await poll(f, [member]);
    await poll(f, [member, member]);
    expect(await collector()).toMatchObject({
      rejectedAt: f.time.now,
      resumedAt: null,
      rejectedSessions: 2,
    });
    await poll(f, [member, member]);
    expect(await collector()).toMatchObject({
      rejectedAt: f.time.now,
      resumedAt: f.time.now,
      rejectedSessions: 4,
    });
    f.time.now = new Date(f.time.now.getTime() + 60 * 60_000);
    await poll(f, []);
    const resumedAt = f.time.now;
    await poll(f, []);
    expect(await collector()).toMatchObject({
      observedAt: f.time.now,
      resumedAt,
    });
  });

  it("rejects only the sessions that share one id in a single response", async () => {
    const f = await liveFixture();
    const shared = liveSession();
    const other = { ...shared, sessionId: "other", ratingKey: "other" };
    expect(
      await poll(f, [shared, { ...shared, playerId: "second" }, other]),
    ).toEqual({
      observed: 3,
      completed: 0,
      rejections: ["duplicate", "duplicate"],
    });
    expect(await recorded(f)).toMatchObject([{ ratingKey: "other" }]);
    // Once the id is unambiguous, its viewer is recorded again.
    await poll(f, [shared, other]);
    expect(await recorded(f)).toMatchObject([
      { ratingKey: "other" },
      { ratingKey: "live", state: "playing" },
    ]);
  });
});

describe("per-session resilient Plex parsing (AI-2302)", () => {
  it("records valid sessions when another session in the same Plex poll is malformed and preserves the hold", async () => {
    const f = await liveFixture();
    const validRaw = {
      ratingKey: "live",
      sessionKey: "7",
      title: "Live title",
      type: "movie",
      duration: 1_000_000,
      viewOffset: 60_000,
      User: { id: "123" },
      Player: {
        machineIdentifier: "player",
        platform: "tvOS",
        state: "playing",
      },
      Session: { id: "valid-plex-session" },
      Media: [{ videoDecision: "directplay", audioDecision: "directplay" }],
    };
    const badRaw = { ...validRaw, User: undefined };
    let viewOffset = 60_000;
    const plexClient = new PlexPlaybackClient(
      {
        baseUrl: "https://plex.example",
        token: "test-only",
        clientIdentifier: "test",
      },
      async () =>
        Response.json({
          MediaContainer: {
            size: 2,
            Metadata: [{ ...validRaw, viewOffset }, badRaw],
          },
        }),
    );
    const run = () => {
      f.time.now = new Date(f.time.now.getTime() + 60_000);
      return new PrismaPlaybackCollector(
        f.db,
        plexClient,
        f.server,
        () => f.time.now,
      ).reconcile();
    };
    expect(await run()).toEqual({
      observed: 2,
      completed: 0,
      rejections: ["unparseable"],
    });
    viewOffset = 120_000;
    expect(await run()).toEqual({
      observed: 2,
      completed: 0,
      rejections: ["unparseable"],
    });
    expect(await recorded(f)).toMatchObject([
      {
        ratingKey: "live",
        state: "playing",
        watchedMs: 60_000,
        maxProgressMs: 120_000,
      },
    ]);
    expect(
      await f.db.playbackCollector.findUniqueOrThrow({
        where: { serverMachineId: f.server },
      }),
    ).toMatchObject({
      rejectedAt: f.time.now,
      resumedAt: f.time.now,
      rejectedSessions: 2,
    });
    const resetEvent = await f.db.applicationEvent.findFirstOrThrow({
      where: {
        kind: "playback_hold_reset",
        payload: { path: ["serverMachineId"], equals: f.server },
      },
    });
    expect(resetEvent.payload).toMatchObject({
      serverMachineId: f.server,
      reason: "unparseable",
    });
  });
});

async function bindLiveMovie(f: LiveFixture, ratingKey: string) {
  const tmdbId = 500_000 + Math.floor(Math.random() * 400_000);
  const media = await f.db.mediaItem.create({
    data: { kind: "movie", title: "Live title", tmdbId },
  });
  await f.db.plexBinding.create({
    data: {
      mediaId: media.id,
      serverMachineId: f.server,
      sectionKey: "movies",
      ratingKey,
      filePath: `/movies/${ratingKey}.mkv`,
    },
  });
  return { media, tmdbId };
}

function pollResult(f: LiveFixture, result: PlexPlaybackPoll) {
  f.time.now = new Date(f.time.now.getTime() + 60_000);
  return new PrismaPlaybackCollector(
    f.db,
    { sessions: () => Promise.resolve(result) },
    f.server,
    () => f.time.now,
  ).reconcile();
}

async function expectSingleCompletion(f: LiveFixture, tmdbId: number) {
  const summary = await f.db.userWatchSummary.findUniqueOrThrow({
    where: {
      userId_kind_tmdbId: { userId: f.member.id, kind: "movie", tmdbId },
    },
  });
  expect(summary.watchCount).toBe(1);
  const stats = await f.service.statistics(f.member, {
    limit: 50,
    source: "plex",
  });
  expect(stats.completedPlays).toBe(1);
  return stats;
}

function insertDirectPlaybackSession(
  f: LiveFixture,
  ratingKey: string,
  title: string,
) {
  return f.db.playbackSession.create({
    data: {
      serverMachineId: f.server,
      serverAccountId: "123",
      userId: f.member.id,
      ratingKey,
      title,
      mediaType: "movie",
      platform: "Web",
      playerId: "browser",
      decision: "direct_play",
      startedAt: new Date(f.time.now.getTime() - 600_000),
      stoppedAt: new Date(f.time.now.getTime() - 300_000),
      lastSeenAt: new Date(f.time.now.getTime() - 300_000),
      durationMs: 300_000,
      watchedMs: 300_000,
      maxProgressMs: 300_000,
      lastProgressMs: 300_000,
      reportingCompleted: true,
      state: "stopped",
      source: "plex",
    },
  });
}

describe("resumed viewing coalescing (AI-2303)", () => {
  it("coalesces a same-player viewing dropped before 85% into one session and counts one watch", async () => {
    const f = await liveFixture();
    const { tmdbId } = await bindLiveMovie(f, "live");
    const first = { ...liveSession(), durationMs: 1_000_000 };
    await poll(f, [{ ...first, progressMs: 300_000 }]);
    await poll(f, [{ ...first, progressMs: 360_000 }]);
    await poll(f, [{ ...first, progressMs: 420_000 }]);
    // Plex drops the session for one poll before completion.
    await poll(f, []);
    // Same player resumes 2 minutes later with a new Plex session id.
    const resumed = { ...first, sessionId: "resumed-plex-session" };
    await poll(f, [{ ...resumed, progressMs: 480_000 }]);
    await poll(f, [{ ...resumed, progressMs: 860_000 }]);
    await poll(f, [{ ...resumed, progressMs: 920_000 }]);
    await poll(f, []);

    const rows = await recorded(f);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      state: "stopped",
      reportingCompleted: true,
      maxProgressMs: 920_000,
    });
    const stats = await expectSingleCompletion(f, tmdbId);
    expect(stats).toMatchObject({ plays: 1, completedPlays: 1 });
  });

  it("counts completion once when a session drops after 85% and resumes shortly after", async () => {
    const f = await liveFixture();
    const { tmdbId } = await bindLiveMovie(f, "live");
    const first = { ...liveSession(), durationMs: 1_000_000 };
    await poll(f, [{ ...first, progressMs: 740_000 }]);
    await poll(f, [{ ...first, progressMs: 800_000 }]);
    await poll(f, [{ ...first, progressMs: 860_000 }]);
    // Dropped after 85%: first session closes and syncs watchCount = 1.
    await poll(f, []);
    // Resumes 2 minutes later to finish the credits.
    await poll(f, [{ ...first, progressMs: 900_000 }]);
    await poll(f, [{ ...first, progressMs: 960_000 }]);
    await poll(f, [{ ...first, progressMs: 990_000, state: "stopped" }]);

    await expectSingleCompletion(f, tmdbId);
  });

  it("counts completion once when the player switches repeatedly after 85%, while counting a fresh rewatch from 0%", async () => {
    const f = await liveFixture();
    const { tmdbId } = await bindLiveMovie(f, "live");
    const tv = { ...liveSession(), durationMs: 1_000_000, playerId: "tv" };
    const phone = { ...tv, playerId: "phone" };

    await poll(f, [{ ...tv, progressMs: 740_000 }]);
    await poll(f, [{ ...tv, progressMs: 800_000 }]);
    await poll(f, [{ ...tv, progressMs: 860_000 }]);
    // Player switches back and forth past 85% on consecutive polls.
    expect(await poll(f, [{ ...phone, progressMs: 890_000 }])).toMatchObject(
      HELD,
    );
    expect(await poll(f, [{ ...tv, progressMs: 920_000 }])).toMatchObject(HELD);
    await poll(f, [{ ...tv, progressMs: 980_000 }]);
    await poll(f, [{ ...tv, progressMs: 995_000, state: "stopped" }]);

    const afterFirst = await f.db.userWatchSummary.findUniqueOrThrow({
      where: {
        userId_kind_tmdbId: { userId: f.member.id, kind: "movie", tmdbId },
      },
    });
    expect(afterFirst.watchCount).toBe(1);
    const firstStats = await f.service.statistics(f.member, {
      limit: 50,
      source: "plex",
    });
    expect(firstStats.completedPlays).toBe(1);

    // Genuine rewatch starting at 0% shortly after still counts as a 2nd watch.
    const rewatch = { ...tv, sessionId: "rewatch-session" };
    for (let progressMs = 0; progressMs <= 900_000; progressMs += 60_000) {
      await pollResult(f, {
        sessions: [{ ...rewatch, progressMs }],
        rejectedSessions: 0,
      });
    }
    await poll(f, []);
    const afterRewatch = await f.db.userWatchSummary.findUniqueOrThrow({
      where: {
        userId_kind_tmdbId: { userId: f.member.id, kind: "movie", tmdbId },
      },
    });
    expect(afterRewatch.watchCount).toBe(2);
    const rewatchStats = await f.service.statistics(f.member, {
      limit: 50,
      source: "plex",
    });
    expect(rewatchStats.completedPlays).toBe(2);
  });
});

describe("playback statistics cache isolation and invalidation", () => {
  it("caches per (userId, userVersion, permissionsHash, query) for 45s and invalidates on collector progress", async () => {
    const f = await liveFixture();
    const playsFor = async (
      actor: MediaActor,
      query?: { limit: number; source?: "plex" | "tautulli" },
    ) => {
      const stats = await f.service.statistics(actor, query ?? { limit: 50 });
      return stats.plays;
    };
    expect(await playsFor(f.member)).toBe(1);
    expect(await playsFor(f.owner)).toBe(2);

    // Direct DB insert bypasses collector/importer: cached entry stays warm within 45s.
    await insertDirectPlaybackSession(
      f,
      "direct-insert-1",
      "Uncached Direct Film",
    );
    expect(await playsFor(f.member)).toBe(1);

    // Different query bypasses the cached key immediately.
    expect(await playsFor(f.member, { limit: 50, source: "plex" })).toBe(1);

    // Bumping MediaUser.version busts that actor's cache entry while keeping other actors isolated.
    await f.db.mediaUser.update({
      where: { id: f.member.id },
      data: { version: { increment: 1 } },
    });
    expect(await playsFor(f.member)).toBe(2);
    expect(await playsFor(f.owner)).toBe(2);

    // Changing permissions (role demotion) busts cache immediately even without bumping version.
    await f.db.mediaUser.update({
      where: { id: f.owner.id },
      data: { role: "member" },
    });
    expect(await playsFor(f.owner)).toBe(0);
    await f.db.mediaUser.update({
      where: { id: f.owner.id },
      data: { role: "owner" },
    });

    // Advancing clock by 45s expires the owner's previous cached entry.
    f.time.now = new Date(f.time.now.getTime() + 45_000);
    expect(await playsFor(f.owner)).toBe(3);

    // Collector progress invalidates immediately without waiting 45s.
    await insertDirectPlaybackSession(
      f,
      "direct-insert-2",
      "Post Collector Film",
    );
    expect(await playsFor(f.owner)).toBe(3);
    await f.collector.reconcile();
    expect(await playsFor(f.owner)).toBe(4);
  });
});
