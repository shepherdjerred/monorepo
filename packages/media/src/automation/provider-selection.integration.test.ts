import { randomBytes } from "node:crypto";
import { expect, test } from "vitest";
import { z } from "zod";
import { automationTestHarness } from "#testing/automation.ts";
import {
  loadProfile,
  searchCandidates,
} from "#automation/acquisition-candidates.ts";
import { readProviderCandidateAdmission } from "#automation/provider-selection.ts";
import { heldTransferHashes } from "#automation/transfer-recovery/reservation.ts";
import { StoredCandidateSchema } from "#automation/providers.ts";
import { FilePlanEntrySchema } from "#shared/file-plan.ts";
import { defaultScope } from "#shared/editions/scope.ts";

const h = automationTestHarness();

function makeHexHash() {
  return randomBytes(20).toString("hex");
}

function makePlanEntry(mediaId: string) {
  return FilePlanEntrySchema.parse({
    assetId: crypto.randomUUID(),
    mediaIds: [mediaId],
    generations: { [mediaId]: 0 },
    libraryKind: "tv",
    downloadPath: "Show.S01E01.mkv",
    libraryPath: "Show/Season 01/Show - S01E01.mkv",
    checksum: "a".repeat(64),
    sizeBytes: "1000",
    properties: {},
    operationId: crypto.randomUUID(),
    previousAssetId: null,
    previousChecksum: null,
    previousVersion: null,
    previousSidecars: [],
    embeddedSubtitles: [],
  });
}

async function createSeasonFixture() {
  const db = h.database();
  const f = await h.fixture("400", { kind: "episode" });
  if (f.series === null) throw new Error("Missing series fixture");
  await db.mediaItem.update({
    where: { id: f.series.id },
    data: { year: 2024, originalLanguage: "en" },
  });
  const cour2Episode = await db.mediaItem.create({
    data: {
      kind: "episode",
      title: "Episode Twenty-Five",
      parentId: f.series.id,
      seasonNumber: 1,
      episodeNumber: 25,
      availability: "wanted",
    },
  });
  await db.mediaIntent.create({
    data: {
      mediaId: cour2Episode.id,
      edition: "default",
      editionRootId: f.series.id,
      profileId: f.profile.id,
      availability: "wanted",
      generation: 0,
    },
  });
  await db.qualityProfileVersion.upsert({
    where: {
      profileId_version: {
        profileId: f.profile.id,
        version: f.profile.version,
      },
    },
    create: {
      profileId: f.profile.id,
      version: f.profile.version,
      rules: z.record(z.string(), z.json()).parse(f.profile.rules),
    },
    update: {},
  });
  const profile = await loadProfile(db, f.media.id);
  if (profile === null) throw new Error("Missing fixture profile");
  const createRelease = async (input: {
    infoHash: string;
    title: string;
    mediaIds: string[];
  }) => {
    const source = StoredCandidateSchema.parse({
      ...f.source,
      providerReleaseId: crypto.randomUUID(),
      title: input.title,
      infoHash: input.infoHash,
      download: {
        kind: "magnet",
        value: `magnet:?xt=urn:btih:${input.infoHash}`,
      },
    });
    const row = await db.releaseCandidate.create({
      data: {
        providerId: source.providerId,
        providerReleaseId: source.providerReleaseId,
        title: source.title,
        mediaIds: input.mediaIds,
        attributes: {
          mediaIds: input.mediaIds,
          identityConfidence: "exact",
          quality: "WEB-1080p",
          codec: "H264",
          audioLanguages: ["en"],
          sizeBytes: source.sizeBytes,
          scoreTags: [],
        },
        evaluation: {},
        sourceEvidence: { infoHash: input.infoHash },
        encryptedSource: h.cipher.encrypt(
          JSON.stringify(source),
          `release:${source.providerId}:${source.providerReleaseId}`,
        ),
      },
    });
    return { row, source };
  };
  return {
    db,
    f,
    series: f.series,
    cour1Episode: f.media,
    cour2Episode,
    profile,
    createRelease,
  };
}

test("heldTransferHashes excludes owned non-removed torrents and allows removed or unowned torrents", async () => {
  const { db, series, cour1Episode, cour2Episode, createRelease } =
    await createSeasonFixture();
  const seedingHash = makeHexHash();
  const removedHash = makeHexHash();
  const unownedHash = makeHexHash();
  const mediaIds = [cour1Episode.id, cour2Episode.id];
  const makeAttemptWithTorrent = async (
    infoHash: string,
    torrentData: { owned: boolean; state: string },
  ) => {
    const { row: release } = await createRelease({
      infoHash,
      title: `${series.title}.2024.S01.1080p.WEB-DL.H264`,
      mediaIds,
    });
    const torrent = await db.torrent.create({
      data: {
        infoHash,
        qbittorrentId: infoHash,
        providerId: release.providerId,
        owned: torrentData.owned,
        state: torrentData.state,
        seedingPolicy: { kind: "public" },
      },
    });
    const op = await db.operation.create({
      data: { kind: "reconcile_media", targetId: cour1Episode.id, payload: {} },
    });
    await db.acquisitionAttempt.create({
      data: {
        releaseId: release.id,
        mediaIds,
        generations: { [cour1Episode.id]: 0, [cour2Episode.id]: 0 },
        state: "completed",
        operationId: op.id,
        torrentId: torrent.id,
      },
    });
  };
  await makeAttemptWithTorrent(seedingHash, { owned: true, state: "seeding" });
  await makeAttemptWithTorrent(removedHash, { owned: true, state: "removed" });
  await makeAttemptWithTorrent(unownedHash, { owned: false, state: "seeding" });

  const held = await heldTransferHashes(db, defaultScope(cour2Episode.id));
  expect(held.has(seedingHash)).toBe(true);
  expect(held.has(removedHash)).toBe(false);
  expect(held.has(unownedHash)).toBe(false);
});

async function seedOwnedTorrentAttempt(input: {
  db: ReturnType<typeof h.database>;
  hash: string;
  providerId: string;
  releaseId: string;
  targetId: string;
  mediaIds: string[];
  state: string;
  filePlan?: ReturnType<typeof makePlanEntry>[];
}) {
  const torrent = await input.db.torrent.create({
    data: {
      infoHash: input.hash,
      qbittorrentId: input.hash,
      providerId: input.providerId,
      owned: true,
      state: "seeding",
      seedingPolicy: { kind: "public" },
    },
  });
  const op = await input.db.operation.create({
    data: { kind: "reconcile_media", targetId: input.targetId, payload: {} },
  });
  const generations = Object.fromEntries(input.mediaIds.map((id) => [id, 0]));
  await input.db.acquisitionAttempt.create({
    data: {
      releaseId: input.releaseId,
      mediaIds: input.mediaIds,
      generations,
      state: input.state,
      operationId: op.id,
      torrentId: torrent.id,
      ...(input.filePlan === undefined ? {} : { filePlan: input.filePlan }),
    },
  });
  return torrent;
}

test("readProviderCandidateAdmission rejects candidates owned by another non-removed torrent and admits them once removed", async () => {
  const { db, series, cour1Episode, cour2Episode, profile, createRelease } =
    await createSeasonFixture();
  const hash = makeHexHash();
  const { row: originalRelease } = await createRelease({
    infoHash: hash,
    title: `${series.title}.2024.S01.1080p.WEB-DL.H264`,
    mediaIds: [cour1Episode.id],
  });
  const { row: relistedRelease } = await createRelease({
    infoHash: hash,
    title: `${series.title}.2024.S01.1080p.WEB-DL.H264.RELIST`,
    mediaIds: [cour2Episode.id],
  });
  const torrent = await seedOwnedTorrentAttempt({
    db,
    hash,
    providerId: originalRelease.providerId,
    releaseId: originalRelease.id,
    targetId: cour1Episode.id,
    mediaIds: [cour1Episode.id],
    state: "downloading",
  });

  const ctx = h.context();
  // Even for a relisted GUID and an episode not in the original attempt's mediaIds,
  // an owned non-removed torrent with the same infoHash must be rejected.
  expect(
    await readProviderCandidateAdmission(ctx, {
      releaseId: relistedRelease.id,
      mediaId: cour2Episode.id,
      profile,
      rank: 0,
    }),
  ).toMatchObject({
    accepted: false,
    reason: "torrent_already_owned",
  });

  await db.torrent.update({
    where: { id: torrent.id },
    data: { state: "removed" },
  });
  expect(
    await readProviderCandidateAdmission(ctx, {
      releaseId: relistedRelease.id,
      mediaId: cour2Episode.id,
      profile,
      rank: 0,
    }),
  ).toMatchObject({
    accepted: true,
  });
});

test("uncovered cour-2 episode skips completed partial cour-1 batch even after torrent removal and selects cour-2 candidate", async () => {
  const { db, series, cour1Episode, cour2Episode, profile, createRelease } =
    await createSeasonFixture();
  const cour1Hash = makeHexHash();
  const cour2Hash = makeHexHash();
  const seasonIds = [cour1Episode.id, cour2Episode.id];
  const { row: cour1Release, source: cour1Source } = await createRelease({
    infoHash: cour1Hash,
    title: `${series.title}.2024.S01.1080p.WEB-DL.H264`,
    mediaIds: seasonIds,
  });
  const { row: cour1Relisted } = await createRelease({
    infoHash: cour1Hash,
    title: `${series.title}.2024.S01.1080p.WEB-DL.H264.ALT`,
    mediaIds: seasonIds,
  });
  const { source: cour2Source } = await createRelease({
    infoHash: cour2Hash,
    title: `${series.title}.2024.S01E25.1080p.WEB-DL.H264`,
    mediaIds: [cour2Episode.id],
  });
  const cour1Torrent = await seedOwnedTorrentAttempt({
    db,
    hash: cour1Hash,
    providerId: cour1Release.providerId,
    releaseId: cour1Release.id,
    targetId: cour1Episode.id,
    mediaIds: seasonIds,
    state: "completed",
    filePlan: [makePlanEntry(cour1Episode.id)],
  });

  const ctx = h.context();
  ctx.providers = {
    withProvider: async (_providerId, work) =>
      work({ search: () => Promise.resolve([cour1Source, cour2Source]) }),
  };

  // While seeding, searchCandidates skips cour-1 and picks cour-2.
  const whileSeeding = await searchCandidates(ctx, cour2Episode.id, profile);
  expect(whileSeeding).toHaveLength(1);
  const selectedId = whileSeeding[0];
  if (selectedId === undefined)
    throw new Error("Expected cour-2 candidate to be selected");
  const picked = await db.releaseCandidate.findUniqueOrThrow({
    where: { id: selectedId },
  });
  expect(picked.providerReleaseId).toBe(cour2Source.providerReleaseId);

  // Even after the cour-1 torrent is removed from qBittorrent, cour-2 still
  // skips the completed partial cour-1 release (and any relisting of its hash).
  await db.torrent.update({
    where: { id: cour1Torrent.id },
    data: { state: "removed" },
  });
  expect(
    await readProviderCandidateAdmission(ctx, {
      releaseId: cour1Release.id,
      mediaId: cour2Episode.id,
      profile,
      rank: 0,
    }),
  ).toMatchObject({
    accepted: false,
    reason: "partial_pack_target_uncovered",
  });
  expect(
    await readProviderCandidateAdmission(ctx, {
      releaseId: cour1Relisted.id,
      mediaId: cour2Episode.id,
      profile,
      rank: 0,
    }),
  ).toMatchObject({
    accepted: false,
    reason: "partial_pack_target_uncovered",
  });

  // A covered cour-1 episode can still re-admit the release once the torrent is removed.
  expect(
    await readProviderCandidateAdmission(ctx, {
      releaseId: cour1Release.id,
      mediaId: cour1Episode.id,
      profile,
      rank: 0,
    }),
  ).toMatchObject({
    accepted: true,
  });
});
