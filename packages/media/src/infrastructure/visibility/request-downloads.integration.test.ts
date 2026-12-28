import { expect, test } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { DOWNLOAD_PROGRESS_MAX_AGE_MS } from "#shared/api.ts";
import { readRequestDiskSizes } from "./request-enrichment.ts";
import { visibilityFixture } from "./test-fixture.ts";

const harness = automationTestHarness();

async function activeDownload() {
  const db = harness.database();
  const f = await visibilityFixture(db);
  const member = { ...f.member, role: "member" as const };
  const owner = { ...f.owner, role: "owner" as const };
  const scope = { mediaId: f.media.id, edition: "default" } as const;
  const target = await db.mediaIntent.findUniqueOrThrow({
    where: { mediaId_edition: scope },
  });
  await db.acquisitionReservation.create({
    data: {
      ...scope,
      attemptId: f.attempt.id,
      generation: target.generation,
    },
  });
  const observe = async (
    torrentId: string,
    torrent: Partial<typeof f.observation.torrent> & { eta?: number },
    observedAt = new Date(),
  ) => {
    await db.torrent.update({
      where: { id: torrentId },
      data: {
        observation: {
          ...f.observation,
          torrent: { ...f.observation.torrent, ...torrent },
        },
        observedAt,
      },
    });
    return observedAt.toISOString();
  };
  const read = async () => {
    const requests = await f.app.listRequests(member);
    const row = requests.find((request) => request.id === f.request.id);
    if (row === undefined) throw new Error("Download request is missing");
    return row.download;
  };
  return { ...f, member, owner, scope, target, observe, read };
}

test("request telemetry follows exact reservation, reading user and observation freshness", async () => {
  const f = await activeDownload();
  const { db, owner, scope, target, torrent } = f;
  const observedAt = await f.observe(torrent.id, { progress: 0.62, eta: 480 });
  expect(await f.read()).toEqual({
    progress: 0.62,
    etaSeconds: 480,
    observedAt,
    transferGroup: 0,
  });
  const ownerRequests = await f.app.listRequests(owner);
  const otherUsersRow = ownerRequests.find(
    (request) => request.id === f.request.id,
  );
  expect(otherUsersRow).toBeDefined();
  expect(otherUsersRow).not.toHaveProperty("download");

  await f.observe(
    torrent.id,
    { progress: 0.62, eta: 480 },
    new Date(Date.now() - DOWNLOAD_PROGRESS_MAX_AGE_MS - 1),
  );
  expect(await f.read()).toBeUndefined();
  await f.observe(torrent.id, { eta: 480, state: "stalledDL" });
  expect(await f.read()).toMatchObject({ progress: 0.4, etaSeconds: null });
  await f.observe(torrent.id, { eta: 480, progress: 1 });
  expect(await f.read()).toBeUndefined();
  await f.observe(torrent.id, { eta: 480 });
  await db.acquisitionReservation.update({
    where: { mediaId_edition: scope },
    data: { generation: target.generation + 1 },
  });
  expect(await f.read()).toBeUndefined();
});

test("a replaced attempt cannot lend a fresh observation to its successor", async () => {
  const f = await activeDownload();
  const { db, scope, target } = f;
  expect(await f.read()).toMatchObject({ progress: 0.4, etaSeconds: null });
  const successorTorrent = await db.torrent.create({
    data: {
      infoHash: crypto.randomUUID().replaceAll("-", "").padEnd(40, "a"),
      providerId: f.torrent.providerId,
      owned: true,
      seedingPolicy: { kind: "public" },
      state: "downloading",
    },
  });
  const operation = await db.operation.create({
    data: {
      userId: f.member.id,
      idempotencyKey: crypto.randomUUID(),
      kind: "reconcile_media",
      targetId: scope.mediaId,
      payload: {},
    },
  });
  const successor = await db.acquisitionAttempt.create({
    data: {
      operationId: operation.id,
      releaseId: f.release.id,
      sponsorRequestId: f.request.id,
      mediaIds: [scope.mediaId],
      generations: { [scope.mediaId]: target.generation },
      state: "downloading",
      torrentId: successorTorrent.id,
    },
  });
  await db.acquisitionReservation.update({
    where: { mediaId_edition: scope },
    data: { attemptId: successor.id },
  });
  expect(await f.read()).toBeUndefined();
  await f.observe(successorTorrent.id, { eta: 1000, progress: 0.1 });
  expect(await f.read()).toMatchObject({ progress: 0.1, etaSeconds: 1000 });
  await db.torrent.update({
    where: { id: successorTorrent.id },
    data: { owned: false },
  });
  expect(await f.read()).toBeUndefined();
});

test("malformed stored observations fail the request read", async () => {
  const f = await activeDownload();
  await f.observe(f.torrent.id, { progress: 2 });
  await expect(f.read()).rejects.toThrow(/progress/u);
});

test("post-download status follows the current edition, attempt and coordinator", async () => {
  const f = await activeDownload();
  const { db, member, owner, scope, target } = f;
  const ownRow = async () => {
    const rows = await f.app.listRequests(member);
    return rows.find((row) => row.id === f.request.id);
  };
  expect(await ownRow()).not.toHaveProperty("importProgress");
  await f.observe(
    f.torrent.id,
    { progress: 1 },
    new Date(Date.now() - DOWNLOAD_PROGRESS_MAX_AGE_MS - 1),
  );
  await db.torrent.update({
    where: { id: f.torrent.id },
    data: { state: "seeding" },
  });
  expect(await ownRow()).toMatchObject({
    importProgress: { state: "checking" },
  });
  expect(await ownRow()).not.toHaveProperty("download");

  const previousResult = { reason: "movie_file_operation_conflict" };
  await db.operation.update({
    where: { id: f.operation.id },
    data: { status: "reconciling", result: previousResult },
  });
  const coordinator = await db.operation.create({
    data: {
      userId: member.id,
      kind: "reconcile_media",
      targetId: scope.mediaId,
      payload: {},
      status: "running",
    },
  });
  await db.acquisitionAttempt.update({
    where: { id: f.attempt.id },
    data: { state: "imported", coordinatorOperationId: coordinator.id },
  });
  expect(await ownRow()).toMatchObject({
    importProgress: { state: "importing" },
  });
  await db.operation.update({
    where: { id: coordinator.id },
    data: {
      status: "reconciling",
      result: { reason: "movie_staging_checkpoint" },
    },
  });
  expect(await ownRow()).toMatchObject({
    importProgress: { state: "importing" },
  });

  const blocked = { state: "blocked", reason: "staging_conflict" };
  await db.operation.update({
    where: { id: coordinator.id },
    data: { status: "reconciling", result: previousResult },
  });
  expect(await ownRow()).toMatchObject({ importProgress: blocked });
  expect(await f.app.getMedia(member, scope.mediaId)).toMatchObject({
    importProgress: blocked,
  });
  const ownerRows = await f.app.listRequests(owner);
  const ownerRow = ownerRows.find((row) => row.id === f.request.id);
  expect(ownerRow).toBeDefined();
  expect(ownerRow).not.toHaveProperty("importProgress");

  await db.acquisitionAttempt.update({
    where: { id: f.attempt.id },
    data: { generations: { [scope.mediaId]: target.generation + 1 } },
  });
  expect(await ownRow()).not.toHaveProperty("importProgress");
  expect(await f.app.getMedia(member, scope.mediaId)).not.toHaveProperty(
    "importProgress",
  );
});

test("one request for only new episodes does not break the whole list", async () => {
  const f = await activeDownload();
  const from = new Date("2026-12-24T00:00:00.000Z");
  await f.db.mediaRequest.update({
    where: { id: f.request.id },
    data: { newEpisodesFrom: from },
  });
  expect(await f.app.listRequests(f.member)).toEqual([
    expect.objectContaining({
      id: f.request.id,
      newEpisodesFrom: from.toISOString(),
    }),
  ]);
});

test("readRequestDiskSizes sums distinct published assets once per root without collapsing equal byte sizes", async () => {
  const db = harness.database();
  const show = await db.mediaItem.create({
    data: { kind: "series", title: `Disk Size Show ${crypto.randomUUID()}` },
  });
  const season = await db.mediaItem.create({
    data: {
      kind: "season",
      title: "Season 1",
      parentId: show.id,
      seasonNumber: 1,
    },
  });
  const episodes = [];
  for (let number = 1; number <= 5; number++) {
    const ep = await db.mediaItem.create({
      data: {
        kind: "episode",
        title: `Ep ${String(number)}`,
        parentId: season.id,
        seasonNumber: 1,
        episodeNumber: number,
        availability: "available",
      },
    });
    await db.mediaIntent.create({ data: { mediaId: ep.id } });
    episodes.push(ep);
  }
  const [ep1, ep2, ep3, ep4, ep5] = episodes;
  if (!ep1 || !ep2 || !ep3 || !ep4 || !ep5)
    throw new Error("Missing fixture episodes");
  // Two distinct files with identical sizeBytes (1000 each -> 2000 total).
  for (const ep of [ep1, ep2]) {
    await db.libraryAsset.create({
      data: {
        path: `/library/disk-${crypto.randomUUID()}.mkv`,
        sizeBytes: 1000n,
        properties: {},
        owned: true,
        state: "published",
        coverage: { create: { mediaId: ep.id, current: true } },
      },
    });
  }
  // One multi-episode file covering ep3 & ep4 (counted once -> +2500).
  await db.libraryAsset.create({
    data: {
      path: `/library/disk-${crypto.randomUUID()}.mkv`,
      sizeBytes: 2500n,
      properties: {},
      owned: true,
      state: "published",
      coverage: {
        create: [
          { mediaId: ep3.id, current: true },
          { mediaId: ep4.id, current: true },
        ],
      },
    },
  });
  // Superseded and quarantined files must be excluded.
  await db.libraryAsset.create({
    data: {
      path: `/library/disk-${crypto.randomUUID()}.mkv`,
      sizeBytes: 9999n,
      properties: {},
      owned: true,
      state: "published",
      coverage: { create: { mediaId: ep1.id, current: false } },
    },
  });
  await db.libraryAsset.create({
    data: {
      path: `/library/disk-${crypto.randomUUID()}.mkv`,
      sizeBytes: 8888n,
      properties: {},
      owned: true,
      state: "quarantined",
      coverage: { create: { mediaId: ep5.id, current: true } },
    },
  });

  const sizes = await db.$transaction((tx) =>
    readRequestDiskSizes(tx, [show.id]),
  );
  expect(sizes.get(show.id)).toBe(4500);
});
