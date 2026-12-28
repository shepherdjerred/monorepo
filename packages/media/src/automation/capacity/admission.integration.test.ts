import { randomBytes } from "node:crypto";
import { expect, test } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { createAcquisitionActivities } from "#automation/acquisition.ts";
import { StoredCandidateSchema } from "#automation/providers.ts";
import { queueOperation } from "#automation/store.ts";
import { compileQualityGuide } from "#domain/quality-guide/compile.ts";
import guides from "#domain/quality-guide/guide-fixture.json";
import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import { CAPACITY_SAMPLE_MAX_AGE_MS } from "#shared/capacity/contract.ts";
import { PublicReleaseAttributesSchema } from "#shared/api.ts";
import { evaluateDownloadCapacity } from "./admission.ts";

const GIB = 1024n ** 3n;
const h = automationTestHarness();

async function seedCapacity(
  roles: Record<
    string,
    {
      totalBytes: bigint;
      availableBytes: bigint;
      observedAt?: Date;
      outcome?: string;
    }
  >,
) {
  const db = h.database();
  await db.mediaCapacityObservation.deleteMany();
  const now = new Date();
  for (const [role, entry] of Object.entries(roles)) {
    const outcome = entry.outcome ?? "observed";
    await db.mediaCapacityObservation.create({
      data: {
        role,
        outcome,
        reason: outcome === "observed" ? null : "statfs_failed",
        observedAt: outcome === "observed" ? (entry.observedAt ?? now) : null,
        completedAt: now,
        totalBytes: outcome === "observed" ? entry.totalBytes : null,
        availableBytes: outcome === "observed" ? entry.availableBytes : null,
      },
    });
  }
}

async function allowLargeRelease(
  profileId: string,
  releaseId: string,
  sizeBytes: number,
) {
  const db = h.database();
  const rules = {
    qualities: ["WEB-1080p"],
    rejectedCodecs: [],
    requiredAudioLanguages: [],
    minimumBytes: 1,
    maximumBytes: Number(100n * GIB),
    minimumScore: 0,
    tagScores: {},
    cutoffQuality: "WEB-1080p",
    cutoffScore: 0,
  };
  await db.qualityProfile.update({
    where: { id: profileId },
    data: { rules },
  });
  await db.qualityProfileVersion.updateMany({
    where: { profileId },
    data: { rules },
  });
  const release = await db.releaseCandidate.findUniqueOrThrow({
    where: { id: releaseId },
  });
  const parsed = PublicReleaseAttributesSchema.parse(release.attributes);
  await db.releaseCandidate.update({
    where: { id: releaseId },
    data: {
      attributes: {
        ...parsed,
        sizeBytes,
      },
    },
  });
}

function buildTorrentPayload(input: {
  hash: string;
  tags: string;
  savePath: string;
  size: number;
  progress: number;
  ratio: number | { kind: "finite"; value: number };
}) {
  return {
    auto_tmm: false,
    category: "media",
    content_path: `${input.savePath}/fixture.mkv`,
    force_start: false,
    hash: input.hash,
    inactive_seeding_time_limit: -1,
    infohash_v1: input.hash,
    infohash_v2: "",
    max_inactive_seeding_time: -1,
    max_ratio: -1,
    max_seeding_time: -1,
    name: "fixture",
    progress: input.progress,
    ratio: input.ratio,
    ratio_limit: -1,
    save_path: input.savePath,
    seeding_time: 0,
    seeding_time_limit: -1,
    share_limit_action: "Stop",
    size: input.size,
    state: "downloading",
    tags: input.tags,
  };
}

function qbitSuccessTransport(
  infoHash: string,
  size: number,
  onAdd: () => void,
): Parameters<typeof h.context>[0] {
  let added: Record<string, unknown> | null = null;
  return (url, init) => {
    if (url.pathname.endsWith("/auth/login"))
      return Promise.resolve(
        new Response("Ok.", {
          headers: { "set-cookie": "SID=fixture; HttpOnly" },
        }),
      );
    if (url.pathname.endsWith("/torrents/info"))
      return Promise.resolve(Response.json(added === null ? [] : [added]));
    if (
      url.pathname.endsWith("/torrents/add") &&
      init.body instanceof URLSearchParams
    ) {
      onAdd();
      added = buildTorrentPayload({
        hash: infoHash,
        tags: init.body.get("tags") ?? "",
        savePath: init.body.get("savepath") ?? "",
        size,
        progress: 0,
        ratio: 0,
      });
      return Promise.resolve(
        Response.json({
          added_torrent_ids: [infoHash],
          failure_count: 0,
          pending_count: 0,
          success_count: 1,
        }),
      );
    }
    return Promise.reject(new Error(`Unexpected request: ${url.pathname}`));
  };
}

test("manual grab returns blocked and automatic movie grab returns waiting when capacity is insufficient or unavailable", async () => {
  const db = h.database();
  const f = await h.fixture("cap-manual-1");
  await allowLargeRelease(f.profile.id, f.release.id, Number(10n * GIB));

  const ctx = h.context();
  ctx.gates.capacityObservation = () => Promise.resolve(true);
  const activities = createAcquisitionActivities(ctx);

  // Missing observations => manual grab returns blocked and rolls back version
  await db.mediaCapacityObservation.deleteMany();
  const before = await db.mediaItem.findUniqueOrThrow({
    where: { id: f.media.id },
  });
  expect(await activities.reconcileMediaIntent(f.input)).toEqual({
    status: "blocked",
    attemptId: null,
    reason: "capacity_observation_unavailable",
  });
  expect(
    await db.acquisitionAttempt.count({
      where: { mediaIds: { has: f.media.id } },
    }),
  ).toBe(0);
  const after = await db.mediaItem.findUniqueOrThrow({
    where: { id: f.media.id },
  });
  expect(after.version).toBe(before.version);

  // Insufficient /downloads => manual grab returns blocked
  await seedCapacity({
    downloads: { totalBytes: 500n * GIB, availableBytes: 55n * GIB },
    movies: { totalBytes: 500n * GIB, availableBytes: 200n * GIB },
  });
  expect(await activities.reconcileMediaIntent(f.input)).toEqual({
    status: "blocked",
    attemptId: null,
    reason: "insufficient_download_capacity",
  });

  // Same tight capacity on an automatic reconcile_media operation => waiting
  const autoOperationId = await queueOperation(db, {
    key: crypto.randomUUID(),
    kind: "reconcile_media",
    targetId: f.media.id,
    payload: {
      mediaId: f.media.id,
      generation: f.input.generation,
      releaseId: f.release.id,
    },
  });
  expect(
    await activities.reconcileMediaIntent({
      ...f.input,
      operationId: autoOperationId,
    }),
  ).toEqual({
    status: "waiting",
    attemptId: null,
    reason: "insufficient_download_capacity",
  });

  // Insufficient /data/movies => manual grab returns blocked
  await seedCapacity({
    downloads: { totalBytes: 500n * GIB, availableBytes: 200n * GIB },
    movies: { totalBytes: 200n * GIB, availableBytes: 25n * GIB },
  });
  expect(await activities.reconcileMediaIntent(f.input)).toEqual({
    status: "blocked",
    attemptId: null,
    reason: "insufficient_library_capacity",
  });

  // Stale observation => manual grab returns blocked
  await seedCapacity({
    downloads: {
      totalBytes: 500n * GIB,
      availableBytes: 200n * GIB,
      observedAt: new Date(Date.now() - CAPACITY_SAMPLE_MAX_AGE_MS - 5000),
    },
    movies: { totalBytes: 200n * GIB, availableBytes: 100n * GIB },
  });
  expect(await activities.reconcileMediaIntent(f.input)).toEqual({
    status: "blocked",
    attemptId: null,
    reason: "capacity_observation_unavailable",
  });
});

test("automatic progressive episode grab returns waiting without downgrading to a smaller lower-quality release", async () => {
  const db = h.database();
  const f = await h.fixture("cap-auto-ep-1", { kind: "episode" });
  if (f.series === null) throw new Error("Fixture series missing");
  const compiled = compileQualityGuide("series", {
    ...guides.sources.series,
    committedAt: guides.committedAt,
    revision: guides.revision,
  });
  const progressive = await db.qualityProfile.create({
    data: {
      name: "Progressive capacity test",
      rules: compiled.rules,
      versions: { create: { version: 0, rules: compiled.rules } },
    },
  });
  await Promise.all([
    db.mediaItem.update({
      where: { id: f.series.id },
      data: { year: 2021, originalLanguage: "en" },
    }),
    db.mediaItem.update({
      where: { id: f.media.id },
      data: { runtimeMinutes: 48, originalLanguage: "en" },
    }),
    db.mediaIntent.update({
      where: targetWhere(defaultScope(f.media.id)),
      data: { profileId: progressive.id },
    }),
  ]);
  const seriesTitle = f.series.title;

  const payload = { mediaId: f.media.id, generation: f.input.generation };
  const operationId = await queueOperation(db, {
    key: crypto.randomUUID(),
    kind: "reconcile_media",
    targetId: f.media.id,
    payload,
  });

  const uhdHash = randomBytes(20).toString("hex");
  const hdHash = randomBytes(20).toString("hex");
  const uhd = StoredCandidateSchema.parse({
    ...f.source,
    infoHash: uhdHash,
    download: { kind: "magnet", value: `magnet:?xt=urn:btih:${uhdHash}` },
    providerReleaseId: crypto.randomUUID(),
    title: `${seriesTitle}.2021.S01E01.2160p.WEB-DL.H265-GROUP`,
    sizeBytes: Number(12n * GIB),
  });
  const hd = StoredCandidateSchema.parse({
    ...f.source,
    infoHash: hdHash,
    download: { kind: "magnet", value: `magnet:?xt=urn:btih:${hdHash}` },
    providerReleaseId: crypto.randomUUID(),
    title: `${seriesTitle}.2021.S01E01.1080p.WEB-DL.H264-GROUP`,
    sizeBytes: Number(3n * GIB),
  });

  // /downloads has 56 GiB free (50 GiB floor => 6 GiB headroom):
  // enough for 3 GiB 1080p downgrade, NOT enough for 12 GiB 2160p top choice.
  await seedCapacity({
    downloads: { totalBytes: 500n * GIB, availableBytes: 56n * GIB },
    tv: { totalBytes: 500n * GIB, availableBytes: 200n * GIB },
  });

  const ctx = h.context();
  ctx.gates.capacityObservation = () => Promise.resolve(true);
  ctx.providers = {
    withProvider: async (_providerId, work) =>
      work({ search: () => Promise.resolve([hd, uhd]) }),
  };

  const result = await createAcquisitionActivities(ctx).reconcileMediaIntent({
    operationId,
    ...payload,
  });
  expect(result).toEqual({
    status: "waiting",
    attemptId: null,
    reason: "insufficient_download_capacity",
  });
  expect(
    await db.acquisitionAttempt.count({
      where: { mediaIds: { has: f.media.id } },
    }),
  ).toBe(0);
});

test("pre-submit gate excludes the submitting attempt, waits when space drops before submit, and submits once space returns", async () => {
  const db = h.database();
  const f = await h.fixture("cap-submit-1");
  const size = Number(10n * GIB);
  await allowLargeRelease(f.profile.id, f.release.id, size);

  // Enough space to reserve (floor 50 + 10 = 60 GiB on /downloads, floor 20 + 10 = 30 GiB on movies)
  await seedCapacity({
    downloads: { totalBytes: 500n * GIB, availableBytes: 60n * GIB },
    movies: { totalBytes: 200n * GIB, availableBytes: 30n * GIB },
  });

  let addCalls = 0;
  const ctx = h.context(
    qbitSuccessTransport(f.source.infoHash, size, () => {
      addCalls++;
    }),
  );
  ctx.gates.capacityObservation = () => Promise.resolve(true);
  const activities = createAcquisitionActivities(ctx);

  const reserved = await activities.reconcileMediaIntent(f.input);
  expect(reserved).toMatchObject({ status: "acquire" });
  if (reserved.attemptId === null) throw new Error("Missing attemptId");

  // Shrink /downloads below threshold before submission => returns waiting, never hits qBit add
  await seedCapacity({
    downloads: { totalBytes: 500n * GIB, availableBytes: 59n * GIB },
    movies: { totalBytes: 200n * GIB, availableBytes: 30n * GIB },
  });
  const submitInput = {
    operationId: f.input.operationId,
    attemptId: reserved.attemptId,
  };
  expect(await activities.submitMediaTorrent(submitInput)).toEqual({
    status: "waiting",
    reason: "insufficient_download_capacity",
  });
  expect(addCalls).toBe(0);
  expect(
    await db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: reserved.attemptId },
    }),
  ).toMatchObject({ state: "reserved" });

  // Restore exact capacity for 1x release (NOT 2x release) to prove excludeAttemptId avoids double-counting self
  await seedCapacity({
    downloads: { totalBytes: 500n * GIB, availableBytes: 60n * GIB },
    movies: { totalBytes: 200n * GIB, availableBytes: 30n * GIB },
  });
  expect(await activities.submitMediaTorrent(submitInput)).toEqual({
    status: "submitted",
    reason: null,
  });
  expect(addCalls).toBe(1);

  // Record a 60%-complete observation on the active torrent and verify partial unwritten bytes in Postgres
  const torrent = await db.torrent.findUniqueOrThrow({
    where: { infoHash: f.source.infoHash },
  });
  await db.torrent.update({
    where: { id: torrent.id },
    data: {
      observation: {
        torrent: buildTorrentPayload({
          hash: f.source.infoHash,
          tags: `media-${f.input.operationId},media-attempt-${reserved.attemptId}`,
          savePath: `/downloads/media/${reserved.attemptId}`,
          size,
          progress: 0.6,
          ratio: { kind: "finite", value: 0 },
        }),
        files: [],
      },
      observedAt: new Date(),
    },
  });

  // Remaining unwritten bytes for 10 GiB at 60% progress = 4 GiB; library still needs full 10 GiB.
  // For a new 5 GiB movie: /downloads needs 50 + 4 + 5 = 59 GiB; /data/movies needs 20 + 10 + 5 = 35 GiB.
  await seedCapacity({
    downloads: { totalBytes: 500n * GIB, availableBytes: 59n * GIB },
    movies: { totalBytes: 200n * GIB, availableBytes: 35n * GIB },
  });
  expect(
    await evaluateDownloadCapacity(db, {
      mediaKind: "movie",
      releaseSizeBytes: 5n * GIB,
    }),
  ).toEqual({ ok: true });

  await seedCapacity({
    downloads: { totalBytes: 500n * GIB, availableBytes: 59n * GIB - 1n },
    movies: { totalBytes: 200n * GIB, availableBytes: 35n * GIB },
  });
  expect(
    await evaluateDownloadCapacity(db, {
      mediaKind: "movie",
      releaseSizeBytes: 5n * GIB,
    }),
  ).toEqual({ ok: false, reason: "insufficient_download_capacity" });
});
