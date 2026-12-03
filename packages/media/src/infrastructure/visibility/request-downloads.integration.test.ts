import { expect, test } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { DOWNLOAD_PROGRESS_MAX_AGE_MS } from "#shared/api.ts";
import { captureMovieAttemptChoice } from "#infrastructure/movie-editions/authority.ts";
import { chooseTestMovieEdition } from "#infrastructure/movie-editions/test-support.ts";
import { visibilityFixture } from "./test-fixture.ts";

const harness = automationTestHarness();
const access = { serverMachineId: "visibility-fixture", movieSectionId: "1" };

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
  const { db, member, owner, scope, target, torrent } = f;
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

  const named = await chooseTestMovieEdition(db, {
    actor: member,
    mediaId: scope.mediaId,
    edition: "directors_cut",
    access,
  });
  await db.mediaIntent.update({
    where: { mediaId_edition: { ...scope, edition: "directors_cut" } },
    data: { availability: "downloading" },
  });
  const memberRequests = await f.app.listRequests(member);
  const namedRow = memberRequests.find(
    (request) => request.id === named.result.requestId,
  );
  expect(namedRow).toBeDefined();
  expect(namedRow).not.toHaveProperty("download");
  expect(await f.read()).toMatchObject({ progress: 0.62, etaSeconds: 480 });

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
      ownershipEpoch: f.runtime.recoveryEpoch,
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
      ...(await captureMovieAttemptChoice(db, {
        sponsorRequestId: f.request.id,
        scope: { ...scope, rootMediaId: scope.mediaId },
        access,
      })),
      operationId: operation.id,
      releaseId: f.release.id,
      sponsorRequestId: f.request.id,
      mediaIds: [scope.mediaId],
      generations: { [scope.mediaId]: target.generation },
      state: "downloading",
      torrentId: successorTorrent.id,
      recoveryEpoch: f.runtime.recoveryEpoch,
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
    data: { ownershipEpoch: f.runtime.recoveryEpoch + 1 },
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
      kind: "reconcile_movie_edition_v4",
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
  const named = await chooseTestMovieEdition(db, {
    actor: member,
    mediaId: scope.mediaId,
    edition: "directors_cut",
    access,
  });
  const memberRows = await f.app.listRequests(member);
  const namedRow = memberRows.find((row) => row.id === named.result.requestId);
  expect(namedRow).toBeDefined();
  expect(namedRow).not.toHaveProperty("importProgress");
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
