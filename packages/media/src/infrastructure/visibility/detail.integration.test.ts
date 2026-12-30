import { expect, test } from "vitest";
import { z } from "zod";
import { PrismaMediaApplication } from "#infrastructure/media-service.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { visibilityFixture } from "./test-fixture.ts";
import { recordCleanupEvaluation } from "./seeding.ts";
import { grantTestRequesterAccess } from "#testing/authority.ts";
import { LEGACY_ACTIVITY_EVENT_KIND } from "#shared/legacy-activity/contract.ts";
import { withTvVisibility } from "./tv.test-support.ts";

const h = automationTestHarness();

test("current direct and root-covered co-requesters see shared progress; exclusion and root cancellation remove it", async () => {
  await withTvVisibility(h.database(), false, async (f) => {
    const joined = await f.db.mediaUser.create({
      data: {
        plexAccountId: crypto.randomUUID(),
        displayName: "Second requester",
      },
    });
    await grantTestRequesterAccess(f.db, joined.id, "fixture-server");
    const request = await f.db.mediaRequest.create({
      data: { userId: joined.id, mediaId: f.media.id },
    });
    const direct = await f.app.getMedia(joined, f.media.id);
    // A member follows the shared download; its acquisition history is the owner's.
    expect(direct.visibility.attempts).toEqual([]);
    expect(direct.visibility.torrents.map((row) => row.id)).toEqual([
      f.torrent.id,
    ]);
    expect(JSON.stringify(direct.visibility)).not.toContain(f.member.id);
    expect(JSON.stringify(direct.visibility)).not.toContain(f.request.id);
    const root = await f.cover(joined);
    // Model the inherited TV leaf after testing its independent direct claim.
    await f.db.mediaRequest.update({
      where: { id: request.id },
      data: { direct: false },
    });
    const covered = await f.app.getMedia(joined, f.media.id);
    expect(covered.visibility.torrents).toHaveLength(1);
    const current = await f.db.mediaRequest.findUniqueOrThrow({
      where: { id: request.id },
    });
    await f.app.cancelRequest(
      joined,
      crypto.randomUUID(),
      current.id,
      current.version,
    );
    const excluded = await f.app.getMedia(joined, f.media.id);
    expect(excluded.visibility.attempts).toEqual([]);
    expect(excluded.visibility.torrents).toEqual([]);
    await f.app.createRequest(joined, crypto.randomUUID(), {
      mediaId: f.media.id,
      subtitleLanguages: [],
      includeSpecials: false,
    });
    const renewedRoot = await f.cover(joined);
    await f.db.mediaRequest.update({
      where: { id: request.id },
      data: { direct: false },
    });
    expect(renewedRoot.id).toBe(root.id);
    const renewed = await f.app.getMedia(joined, f.media.id);
    expect(renewed.visibility.torrents).toHaveLength(1);
    await f.app.cancelRequest(
      joined,
      crypto.randomUUID(),
      renewedRoot.id,
      renewedRoot.version,
    );
    const cancelled = await f.app.getMedia(joined, f.media.id);
    expect(cancelled.visibility.attempts).toEqual([]);
    expect(cancelled.visibility.torrents).toEqual([]);
  });
});

test("persisted progress precedes assets; legacy playback labels and cancelled seeding remain separate", async () => {
  const f = await visibilityFixture(h.database());
  const downloading = await f.app.getMedia(f.member, f.media.id);
  expect(downloading.visibility).toMatchObject({
    playback: { playable: false, upgradeInProgress: false },
    attempts: [],
    torrents: [{ progress: 0.4, freshness: "fresh", diagnostics: null }],
  });
  await f.publish();
  const upgraded = await f.app.getMedia(f.owner, f.media.id);
  expect(upgraded.visibility.playback).toMatchObject({
    playable: false,
    currentAssetId: null,
    currentVersion: null,
    upgradeInProgress: false,
    association: { legacyUnverifiedItems: 0, reconciliationRequiredItems: 1 },
  });
  await f.db.acquisitionAttempt.update({
    where: { id: f.attempt.id },
    data: { state: "cancelled" },
  });
  const currentRequest = await f.db.mediaRequest.findUniqueOrThrow({
    where: { id: f.request.id },
  });
  await f.app.cancelRequest(
    f.member,
    crypto.randomUUID(),
    currentRequest.id,
    currentRequest.version,
  );
  const torrent = await f.db.torrent.update({
    where: { id: f.torrent.id },
    data: {
      state: "seeding",
      observation: {
        ...f.observation,
        torrent: {
          ...f.observation.torrent,
          progress: 1,
          ratio: { kind: "infinite" },
          seeding_time: 100,
        },
      },
      observedAt: new Date(),
    },
  });
  await recordCleanupEvaluation(f.db, torrent, {
    phase: "evaluation",
    status: "protected",
    reason: "source_cleanup_disabled",
    evaluatedAt: new Date(),
  });
  const detail = await f.app.getMedia(f.owner, f.media.id);
  expect(detail.visibility).toMatchObject({
    playback: {
      playable: false,
      upgradeInProgress: false,
      association: { legacyUnverifiedItems: 0, reconciliationRequiredItems: 1 },
    },
    torrents: [
      {
        ratio: { kind: "infinite" },
        seededSeconds: 100,
        diagnostics: {
          obligation: {
            satisfied: true,
            reason: "obligations_satisfied",
            requiredSeconds: 604_800,
          },
          cleanup: {
            status: "protected",
            reason: "source_cleanup_disabled",
            freshness: "current",
          },
        },
      },
    ],
  });
  expect(JSON.stringify(detail)).not.toMatch(/PRIVATE|SECRET|aaaaaa/u);
  expect(JSON.stringify(detail.visibility)).not.toMatch(/bbbbbb/u);
});

test("current role and exact section govern all detail diagnostics and household privacy without blocking restricted reads", async () => {
  const f = await visibilityFixture(h.database());
  await f.publish();
  await f.db.mediaRequest.create({
    data: { mediaId: f.media.id, userId: f.owner.id },
  });
  await f.db.retentionHold.create({
    data: { mediaId: f.media.id, userId: f.owner.id, isPin: true },
  });
  await f.db.watchState.create({
    data: {
      mediaId: f.media.id,
      userId: f.owner.id,
      watched: true,
      source: "plex",
      observedAt: new Date(),
    },
  });
  const member = await f.app.getMedia(f.member, f.media.id);
  expect(member.requests.map((row) => row.userId)).toEqual([f.member.id]);
  expect(member.holds).toEqual([]);
  expect(member.watchStates).toEqual([]);
  expect(member.visibility.torrents[0]?.diagnostics).toBeNull();
  await f.db.mediaUser.update({
    where: { id: f.owner.id },
    data: { role: "member", restricted: true },
  });
  const demoted = await f.app.getMedia(f.owner, f.media.id);
  expect(demoted.visibility.torrents[0]?.diagnostics).toBeNull();
  expect(demoted.requests.map((row) => row.userId)).toEqual([f.owner.id]);
  expect(demoted.removalConfirmation).toBeUndefined();
  await f.db.plexIdentityMapping.update({
    where: { userId: f.owner.id },
    data: { permittedSectionIds: ["9"] },
  });
  await expect(f.app.getMedia(f.owner, f.media.id)).rejects.toMatchObject({
    code: "plex_library_access_required",
  });
});

test("a member's detail withholds acquisition history, seeding figures, the assigned profile and subtitle policies; the owner's keeps them", async () => {
  const f = await visibilityFixture(h.database());
  const profile = await f.db.qualityProfile.create({
    data: {
      name: "Member projection profile",
      rules: {
        qualities: ["WEB-1080p"],
        rejectedCodecs: [],
        requiredAudioLanguages: [],
        minimumBytes: 1,
        maximumBytes: 10_000_000,
        minimumScore: 0,
        tagScores: {},
        cutoffQuality: "WEB-1080p",
        cutoffScore: 0,
      },
    },
  });
  await f.db.mediaIntent.update({
    where: { mediaId_edition: { mediaId: f.media.id, edition: "default" } },
    data: { profileId: profile.id },
  });
  const policy = await f.db.mediaSubtitlePolicyVersion.create({
    data: {
      mediaId: f.media.id,
      version: 0,
      actorId: f.owner.id,
      source: { fixture: "member projection" },
      rules: { schemaVersion: 1, targets: [], protectedReasons: [] },
    },
  });
  const imported = await f.db.applicationEvent.create({
    data: {
      kind: LEGACY_ACTIVITY_EVENT_KIND,
      mediaId: f.media.id,
      payload: {},
    },
  });
  const owner = await f.app.getMedia(f.owner, f.media.id);
  expect(owner.events.some((event) => event.id === imported.id)).toBe(true);
  expect(owner.intent).toMatchObject({
    profileId: profile.id,
    monitoring: true,
  });
  expect(owner.subtitlePolicies.map((row) => row.id)).toEqual([policy.id]);
  expect(owner.visibility.attempts.map((row) => row.id)).toEqual([
    f.attempt.id,
  ]);
  expect(owner.visibility.torrents).toMatchObject([
    {
      id: f.torrent.id,
      state: "downloading",
      freshness: "fresh",
      progress: 0.4,
      ratio: { kind: "finite", value: 0.2 },
      seededSeconds: 0,
      diagnostics: { providerId: "knaben" },
    },
  ]);
  expect(owner.visibility.torrents[0]?.observedAt).toEqual(expect.any(String));
  const member = await f.app.getMedia(f.member, f.media.id);
  expect(member.events.some((event) => event.id === imported.id)).toBe(false);
  expect(member.intent).toEqual({ ...owner.intent, profileId: null });
  expect(member.subtitlePolicies).toEqual([]);
  expect(member.visibility.attempts).toEqual([]);
  expect(member.visibility.torrents).toEqual([
    {
      id: f.torrent.id,
      state: "downloading",
      freshness: "fresh",
      progress: 0.4,
      observedAt: null,
      ratio: null,
      seededSeconds: null,
      diagnostics: null,
    },
  ]);
  expect(member.visibility.playback).toEqual(owner.visibility.playback);
  expect(JSON.stringify(member)).not.toContain(profile.id);
  expect(JSON.stringify(member)).not.toContain(policy.id);
  expect(JSON.stringify(member)).not.toContain(f.attempt.id);
  // The stored role decides, not the role a signed-in session still carries.
  // A former owner follows the download only through a request of their own.
  await f.db.mediaRequest.create({
    data: { mediaId: f.media.id, userId: f.owner.id },
  });
  await f.db.mediaUser.update({
    where: { id: f.owner.id },
    data: { role: "member" },
  });
  const demoted = await f.app.getMedia(f.owner, f.media.id);
  expect(demoted.events.some((event) => event.id === imported.id)).toBe(false);
  expect(demoted.intent?.profileId).toBeNull();
  expect(demoted.subtitlePolicies).toEqual([]);
  expect(demoted.visibility.attempts).toEqual([]);
  expect(demoted.visibility.torrents).toMatchObject([
    { observedAt: null, ratio: null, seededSeconds: null, diagnostics: null },
  ]);
});

test("shared torrent deduplicates visible collection work and never reveals hidden sibling metadata", async () => {
  await withTvVisibility(h.database(), true, async (f) => {
    await f.publish(h.context());
    const hidden = f.episodes.find((episode) => episode.id !== f.media.id);
    if (hidden === undefined) throw new Error("Missing shared TV sibling");
    expect([...f.attempt.mediaIds].sort()).toEqual(
      f.episodes.map((episode) => episode.id).sort(),
    );
    const complete = await f.app.getMedia(f.member, f.series.id);
    expect(complete.visibility.playback).toMatchObject({
      playableItems: 2,
      visibleItems: 2,
    });
    expect(complete.visibility.torrents).toHaveLength(1);
    // A hidden member remains part of physical authority, but its reader section
    // mapping is independently restricted. This is a visibility fault injection.
    const hiddenCurrent = await f.db.mediaItem.findUniqueOrThrow({
      where: { id: hidden.id },
    });
    await f.db.mediaItem.update({
      where: { id: hidden.id },
      data: {
        externalIds: {
          ...z.record(z.string(), z.json()).parse(hiddenCurrent.externalIds),
          plexSectionId: "9",
        },
      },
    });
    // The producer had full TV access. Revoke only the reader's hidden section.
    await f.db.plexIdentityMapping.update({
      where: { userId: f.member.id },
      data: { permittedSectionIds: ["1", "2"] },
    });
    const detail = await f.app.getMedia(f.member, f.series.id);
    expect(detail.visibility.playback).toMatchObject({
      scope: "collection",
      playable: true,
      playableItems: 1,
      visibleItems: 1,
      currentAssetId: null,
      currentVersion: null,
    });
    expect(detail.visibility.torrents).toHaveLength(1);
    expect(JSON.stringify(detail)).not.toContain(hidden.id);
    expect(JSON.stringify(detail)).not.toContain(hidden.title);
    expect(
      await f.db.acquisitionAttempt.findUniqueOrThrow({
        where: { id: f.attempt.id },
      }),
    ).toMatchObject({ mediaIds: f.attempt.mediaIds });
  });
});

test("stale, future and missing observations stay explicit; policy arithmetic does not grant cleanup", async () => {
  const f = await visibilityFixture(h.database());
  for (const [freshness, observedAt] of [
    ["missing", null],
    ["stale", new Date(Date.now() - 600_000)],
    ["future", new Date(Date.now() + 600_000)],
  ] as const) {
    await f.db.torrent.update({
      where: { id: f.torrent.id },
      data: { observedAt },
    });
    const current = await f.app.getMedia(f.owner, f.media.id);
    expect(current.visibility.torrents[0]?.freshness).toBe(freshness);
  }
  await f.db.torrent.update({
    where: { id: f.torrent.id },
    data: {
      observedAt: new Date(),
      seedingPolicy: {
        kind: "private",
        verified: true,
        ratio: 2,
        minimumSeconds: 100,
        combination: "all",
        sizeRule: null,
        evidence: "PRIVATE verification",
      },
      observation: {
        ...f.observation,
        torrent: {
          ...f.observation.torrent,
          progress: 1,
          ratio: { kind: "finite", value: 2 },
          seeding_time: 100,
          share_limit_action: "RemoveWithContent",
        },
      },
    },
  });
  const current = await f.app.getMedia(f.owner, f.media.id);
  const diagnostics = current.visibility.torrents[0]?.diagnostics;
  expect(diagnostics).toMatchObject({
    obligation: { satisfied: true, reason: "obligations_satisfied" },
    protections: expect.arrayContaining([
      "source_in_use",
      "torrent_policy_drift",
    ]),
  });
  expect(JSON.stringify(diagnostics)).not.toContain("PRIVATE");
  await f.db.torrent.update({
    where: { id: f.torrent.id },
    data: { seedingPolicy: { kind: "unknown" } },
  });
  const unknown = await f.app.getMedia(f.owner, f.media.id);
  expect(unknown.visibility.torrents[0]?.diagnostics?.obligation).toMatchObject(
    { satisfied: false, reason: "policy_required" },
  );
});

test("reads are read-only; evaluation CAS refuses stale observation, policy and older results", async () => {
  const f = await visibilityFixture(h.database());
  const before = await f.db.torrent.findUniqueOrThrow({
    where: { id: f.torrent.id },
  });
  const counts = [
    await f.db.applicationEvent.count(),
    await f.db.operation.count(),
    await f.db.outboxCommand.count(),
  ];
  await f.app.getMedia(f.owner, f.media.id);
  await f.app.getMedia(f.member, f.media.id);
  expect(
    await f.db.torrent.findUniqueOrThrow({ where: { id: f.torrent.id } }),
  ).toEqual(before);
  expect([
    await f.db.applicationEvent.count(),
    await f.db.operation.count(),
    await f.db.outboxCommand.count(),
  ]).toEqual(counts);
  const input = {
    phase: "evaluation",
    status: "seeding",
    reason: "seeding_required",
    evaluatedAt: new Date(),
  } as const;
  expect(await recordCleanupEvaluation(f.db, before, input)).toBe(true);
  expect(
    await recordCleanupEvaluation(f.db, before, {
      ...input,
      evaluatedAt: new Date(input.evaluatedAt.getTime() - 1000),
    }),
  ).toBe(false);
  await f.db.torrent.update({
    where: { id: f.torrent.id },
    data: { observedAt: new Date(Date.now() + 1000) },
  });
  expect(await recordCleanupEvaluation(f.db, before, input)).toBe(false);
  const stale = await f.app.getMedia(f.owner, f.media.id);
  expect(stale.visibility.torrents[0]?.diagnostics?.cleanup?.freshness).toBe(
    "stale",
  );
});

test("detail carries its root title's artwork, synopsis and catalog identity; a season and an episode inherit the series'", async () => {
  const f = await visibilityFixture(h.database());
  await f.db.mediaItem.update({
    where: { id: f.media.id },
    data: {
      posterPath: "/movie-poster.jpg",
      backdropPath: "/movie-backdrop.jpg",
      overview: "A movie synopsis.",
    },
  });
  expect(await f.app.getMedia(f.member, f.media.id)).toMatchObject({
    id: f.media.id,
    rootMediaId: f.media.id,
    artwork: {
      posterPath: "/movie-poster.jpg",
      backdropPath: "/movie-backdrop.jpg",
    },
    overview: "A movie synopsis.",
    catalog: { kind: "movie", externalId: f.media.tmdbId },
  });
  const tmdbId =
    (z.int().parse(crypto.getRandomValues(new Uint32Array(1))[0]) %
      1_000_000_000) +
    1;
  const series = await f.db.mediaItem.create({
    data: {
      kind: "series",
      title: "Artwork series",
      tmdbId,
      externalIds: { plexSectionId: "2" },
      posterPath: "/series-poster.jpg",
      overview: "A series synopsis.",
    },
  });
  const season = await f.db.mediaItem.create({
    data: {
      kind: "season",
      title: "Artwork season",
      parentId: series.id,
      seasonNumber: 1,
    },
  });
  // Seasons and episodes store none of this; a stray value must never win.
  const episode = await f.db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Artwork episode",
      parentId: season.id,
      seasonNumber: 1,
      episodeNumber: 1,
      tmdbId,
      posterPath: "/episode-still.jpg",
      backdropPath: "/episode-still.jpg",
      overview: "An episode synopsis.",
    },
  });
  const app = new PrismaMediaApplication(f.db, {
    keepDays: 30,
    serverMachineId: "visibility-fixture",
    visibilitySections: { movie: "1", series: "2" },
  });
  const inherited = {
    rootMediaId: series.id,
    artwork: { posterPath: "/series-poster.jpg", backdropPath: null },
    overview: "A series synopsis.",
    catalog: { kind: "series", externalId: tmdbId },
  };
  for (const media of [series, season, episode])
    expect(await app.getMedia(f.member, media.id)).toMatchObject({
      id: media.id,
      ...inherited,
    });
  // A title TMDB does not know, or whose artwork is not observed yet, has neither.
  await f.db.mediaItem.update({
    where: { id: series.id },
    data: { tmdbId: null, posterPath: null, overview: null },
  });
  expect(await app.getMedia(f.member, episode.id)).toMatchObject({
    rootMediaId: series.id,
    artwork: { posterPath: null, backdropPath: null },
    overview: null,
    catalog: null,
  });
});

test("unmapped episode inherits its actual series library, never an unrelated permitted library", async () => {
  const f = await visibilityFixture(h.database());
  const series = await f.db.mediaItem.create({
    data: {
      kind: "series",
      title: "Private series",
      externalIds: { plexSectionId: "2" },
    },
  });
  const season = await f.db.mediaItem.create({
    data: { kind: "season", title: "Private season", parentId: series.id },
  });
  const episode = await f.db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Private episode",
      parentId: season.id,
      seasonNumber: 1,
      episodeNumber: 1,
    },
  });
  await f.db.plexIdentityMapping.update({
    where: { userId: f.member.id },
    data: { permittedSectionIds: ["9"], permittedMediaKinds: ["series"] },
  });
  const app = new PrismaMediaApplication(f.db, {
    keepDays: 30,
    serverMachineId: "visibility-fixture",
    visibilitySections: { movie: "1", series: "2" },
  });
  await expect(app.getMedia(f.member, episode.id)).rejects.toMatchObject({
    code: "plex_library_access_required",
  });
});

test.each(["rejected", "obsolete", "rolled_back", "failed"] as const)(
  "owner visibility omits source_in_use protection for terminal %s attempts and keeps removed cleanup current",
  async (attemptState) => {
    const f = await visibilityFixture(h.database());
    await f.db.acquisitionAttempt.update({
      where: { id: f.attempt.id },
      data: { state: attemptState },
    });
    if (attemptState === "rolled_back") {
      await f.db.libraryAsset.create({
        data: {
          path: `/library/.control/rollback/${f.attempt.id}.mkv`,
          torrentId: f.torrent.id,
          sizeBytes: 100n,
          checksum: "rolled-back",
          owned: true,
          state: "rejected",
          properties: {},
        },
      });
    }
    const detail = await f.app.getMedia(f.owner, f.media.id);
    expect(detail.visibility.playback.upgradeInProgress).toBe(false);
    expect(
      detail.visibility.torrents[0]?.diagnostics?.protections,
    ).not.toContain("source_in_use");

    if (attemptState === "rejected") {
      const hoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000);
      const removed = await f.db.torrent.update({
        where: { id: f.torrent.id },
        data: { state: "removed", observedAt: hoursAgo },
      });
      await recordCleanupEvaluation(f.db, removed, {
        phase: "removal",
        status: "removed",
        reason: null,
        evaluatedAt: hoursAgo,
      });
      const afterRemoval = await f.app.getMedia(f.owner, f.media.id);
      expect(
        afterRemoval.visibility.torrents[0]?.diagnostics?.cleanup,
      ).toMatchObject({
        status: "removed",
        reason: null,
        freshness: "current",
      });
    }
  },
);
