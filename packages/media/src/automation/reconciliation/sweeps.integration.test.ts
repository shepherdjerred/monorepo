import { expect, test } from "vitest";
import type { Prisma } from "#generated/prisma/client.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { createAcquisitionActivities } from "#automation/acquisition.ts";
import { queueOperation, serializable } from "#automation/store.ts";
import { sweepDownloads } from "./downloads.ts";
import { sweepInventory } from "./inventory.ts";
import { sweepFeeds } from "./feeds.ts";
import { ProviderAdmissionDeferred } from "#automation/providers.ts";

const { database, context, fixture } = automationTestHarness();

async function sweepAllDownloads(ctx: Parameters<typeof sweepDownloads>[0]) {
  const pages = (await ctx.db.acquisitionAttempt.count()) + 1;
  let cursor: string | null = null;
  for (let page = 0; page < pages; page++) {
    const result = await sweepDownloads(ctx, cursor);
    if (result.nextCursor === null) return;
    cursor = result.nextCursor;
  }
  throw new Error("Download sweep did not finish its actual fixture attempts");
}

async function expectSingleRecovery(
  ctx: Parameters<typeof sweepDownloads>[0],
  activities: ReturnType<typeof createAcquisitionActivities>,
  input: Parameters<typeof activities.reconcileMediaIntent>[0],
  attemptId: string,
) {
  await sweepAllDownloads(ctx);
  await sweepAllDownloads(ctx);
  const recovery = await database().operation.findMany({
    where: { idempotencyKey: { startsWith: `recover:${attemptId}:` } },
  });
  expect(recovery).toHaveLength(1);
  const operation = recovery[0];
  if (operation === undefined) throw new Error("Recovery absent");
  expect(
    await activities.reconcileMediaIntent({
      ...input,
      operationId: operation.id,
    }),
  ).toMatchObject({ status: "acquire", attemptId });
}

test("terminated coordinator after reservation commit is recovered once and adopts the same acquisition", async () => {
  const f = await fixture();
  const ctx = context();
  const activities = createAcquisitionActivities(ctx);
  const reserved = await activities.reconcileMediaIntent(f.input);
  if (reserved.attemptId === null) throw new Error("No acquisition reserved");
  const attemptId = reserved.attemptId;
  ctx.describeWorkflow = async (id) =>
    id === `media-operation-${f.input.operationId}`
      ? { status: "TERMINATED", runId: "root-terminal-run" }
      : id === `media-acquire-${attemptId}`
        ? null
        : { status: "RUNNING", runId: "other" };
  await expectSingleRecovery(ctx, activities, f.input, attemptId);
  expect(
    await database().acquisitionAttempt.count({
      where: { mediaIds: { has: f.media.id } },
    }),
  ).toBe(1);
});

test("completed intent_changed coordinator with an active downloading attempt recovers once", async () => {
  const f = await fixture();
  const db = database();
  const ctx = context();
  const activities = createAcquisitionActivities(ctx);
  const reserved = await activities.reconcileMediaIntent(f.input);
  if (reserved.attemptId === null) throw new Error("No acquisition reserved");
  const attemptId = reserved.attemptId;
  await db.acquisitionAttempt.update({
    where: { id: attemptId },
    data: { state: "downloading" },
  });
  await db.operation.update({
    where: { id: f.input.operationId },
    data: { status: "completed", result: { reason: "intent_changed" } },
  });
  ctx.describeWorkflow = async (id) =>
    id === `media-operation-${f.input.operationId}`
      ? { status: "COMPLETED", runId: "completed-root-run" }
      : id === `media-acquire-${attemptId}`
        ? { status: "COMPLETED", runId: "completed-child-run" }
        : { status: "RUNNING", runId: "other" };
  await expectSingleRecovery(ctx, activities, f.input, attemptId);
});

function emptyQbitContext() {
  return context(async (url) => {
    if (url.pathname.endsWith("/auth/login"))
      return new Response("Ok.", {
        headers: { "set-cookie": "QBT_SID_8080=fixture; Path=/" },
      });
    if (url.pathname.endsWith("/torrents/info")) return Response.json([]);
    throw new Error(`Unexpected network call: ${url.pathname}`);
  });
}

test("running child and unknown Temporal history cannot authorize takeover", async () => {
  const f = await fixture();
  const ctx = emptyQbitContext();
  const reserved = await createAcquisitionActivities(ctx).reconcileMediaIntent(
    f.input,
  );
  if (reserved.attemptId === null) throw new Error("No acquisition");
  const attemptId = reserved.attemptId;
  ctx.describeWorkflow = async (id) =>
    id === `media-operation-${f.input.operationId}`
      ? { status: "FAILED", runId: "failed-root" }
      : { status: "RUNNING", runId: "active-child" };
  await sweepAllDownloads(ctx);
  expect(
    await database().operation.count({
      where: { idempotencyKey: { startsWith: `recover:${attemptId}:` } },
    }),
  ).toBe(0);
  await database().acquisitionAttempt.update({
    where: { id: attemptId },
    data: { state: "submission_unknown" },
  });
  ctx.describeWorkflow = async (id) =>
    id === `media-operation-${f.input.operationId}`
      ? { status: "TERMINATED", runId: "failed-root" }
      : null;
  await sweepAllDownloads(ctx);
  expect(
    await database().operation.count({
      where: { idempotencyKey: { startsWith: `recover:${attemptId}:` } },
    }),
  ).toBe(0);
  expect(
    await database().acquisitionAttempt.findUniqueOrThrow({
      where: { id: attemptId },
    }),
  ).toMatchObject({ state: "submission_unknown" });
});

/** Plex lists one file in each library. */
function plexListing(part: { id: number; file: string }) {
  return context(async (url) => {
    if (url.pathname.endsWith("/library/sections"))
      return Response.json({
        MediaContainer: {
          size: 2,
          Directory: [
            { key: "1", type: "movie", title: "Movies" },
            { key: "2", type: "show", title: "TV" },
          ],
        },
      });
    return Response.json({
      MediaContainer: {
        size: 1,
        totalSize: 1,
        Metadata: [
          {
            ratingKey: url.pathname.includes("/1/") ? "movie" : "episode",
            type: "movie",
            title: "Foreign",
            Media: [{ Part: [part] }],
          },
        ],
      },
    });
  });
}

test("inventory keeps the part id that replacing a file needs", async () => {
  const f = await fixture();
  const db = database();
  const file = "/library/owned.mkv";
  const asset = await db.libraryAsset.create({
    data: {
      path: file,
      sizeBytes: 10n,
      checksum: "fixture",
      owned: true,
      state: "published",
      properties: {},
      coverage: { create: { mediaId: f.media.id, current: true } },
    },
  });
  const ctx = plexListing({ id: 77, file });
  const scanId = crypto.randomUUID();
  await sweepInventory(ctx, scanId);
  await sweepInventory(ctx, scanId);
  await sweepInventory(ctx, scanId);
  expect(
    await db.plexBinding.findFirstOrThrow({ where: { mediaId: f.media.id } }),
  ).toMatchObject({ assetId: asset.id, filePath: file, partKey: "77" });
});

test("inventory persists bounded Plex pages without adopting foreign files; absent paths require completed enumeration", async () => {
  const f = await fixture();
  const db = database();
  const asset = await db.libraryAsset.create({
    data: {
      path: "/library/missing.mkv",
      sizeBytes: 10n,
      checksum: "fixture",
      owned: true,
      state: "published",
      properties: {},
      coverage: { create: { mediaId: f.media.id, current: true } },
    },
  });
  const ctx = plexListing({ id: 1, file: "/library/foreign.mkv" });
  const scanId = crypto.randomUUID();
  const firstPage = await sweepInventory(ctx, scanId);
  expect(firstPage.nextCursor).not.toBeNull();
  expect(
    await db.applicationEvent.count({
      where: { mediaId: f.media.id, kind: "inventory_path_unobserved" },
    }),
  ).toBe(0);
  await sweepInventory(ctx, scanId);
  await sweepInventory(ctx, scanId);
  expect(await db.plexInventoryObservation.count({ where: { scanId } })).toBe(
    2,
  );
  expect(
    await db.libraryAsset.findUnique({
      where: { path: "/library/foreign.mkv" },
    }),
  ).toBeNull();
  expect(
    await db.libraryAsset.findUniqueOrThrow({ where: { id: asset.id } }),
  ).toMatchObject({ state: "published" });
  expect(
    await db.applicationEvent.count({
      where: { mediaId: f.media.id, kind: "inventory_path_unobserved" },
    }),
  ).toBe(1);
  expect(await sweepInventory(ctx, scanId)).toEqual({
    processed: 0,
    nextCursor: null,
  });
  expect(
    await db.reconciliationScan.findUniqueOrThrow({ where: { id: scanId } }),
  ).toMatchObject({ state: "completed", completedAt: expect.any(Date) });
});

test("feed sweep records unsupported capability and never disguises title searches as a feed", async () => {
  await fixture();
  const ctx = context();
  await database().mediaProvider.update({
    where: { id: "knaben" },
    data: { enabled: false },
  });
  await database().mediaProvider.create({
    data: { id: "magnetdownload", enabled: true },
  });
  await sweepFeeds(ctx, null, crypto.randomUUID());
  expect(
    await database().mediaProvider.findUniqueOrThrow({
      where: { id: "magnetdownload" },
    }),
  ).toMatchObject({
    feedState: "unsupported_recent_feed",
    lastFeedAt: expect.any(Date),
  });
});

test("feed sweep returns deferral metadata on ProviderAdmissionDeferred without setting feedState error", async () => {
  await fixture();
  const db = database();
  await db.mediaProvider.updateMany({ data: { enabled: false } });
  await db.mediaProvider.upsert({
    where: { id: "knaben" },
    create: {
      id: "knaben",
      enabled: true,
      feedState: "current",
      lastError: null,
    },
    update: { enabled: true, feedState: "current", lastError: null },
  });
  const ctx = context();
  const retryAt = new Date(Date.now() + 25_000);
  ctx.providers = {
    withProvider: () =>
      Promise.reject(
        new ProviderAdmissionDeferred("knaben", retryAt, "cooldown"),
      ),
  };
  const deferred = await sweepFeeds(ctx, null, crypto.randomUUID());
  expect(deferred.processed).toBe(0);
  expect(deferred.nextCursor).toBeNull();
  expect(deferred.retryAfterSeconds).toBeGreaterThanOrEqual(20);
  expect(deferred.retryAfterSeconds).toBeLessThanOrEqual(30);
  expect(
    await db.mediaProvider.findUniqueOrThrow({ where: { id: "knaben" } }),
  ).toMatchObject({ feedState: "current", lastError: null });
});

test("download sweep recovers dead or expired maintain_torrent workflows for rejected and obsolete torrents without duplicating live ones", async () => {
  const f = await fixture();
  const db = database();
  const request = await db.mediaRequest.findFirstOrThrow({
    where: { mediaId: f.media.id },
  });
  const createTorrentWithAttempt = async (input: {
    infoHash: string;
    torrentState: string;
    attemptState: string;
    owned?: boolean;
    cleanupEvaluation?: Prisma.InputJsonObject;
  }) => {
    const torrent = await db.torrent.create({
      data: {
        infoHash: input.infoHash,
        providerId: "knaben",
        owned: input.owned ?? true,
        seedingPolicy: { kind: "privatehd", verified: true, ratio: null },
        state: input.torrentState,
        ...(input.cleanupEvaluation === undefined
          ? {}
          : { cleanupEvaluation: input.cleanupEvaluation }),
      },
    });
    await db.acquisitionAttempt.create({
      data: {
        operationId: crypto.randomUUID(),
        releaseId: f.release.id,
        sponsorRequestId: request.id,
        mediaIds: [f.media.id],
        generations: { [f.media.id]: f.input.generation },
        state: input.attemptState,
        torrentId: torrent.id,
      },
    });
    return torrent;
  };

  // 1. Rejected torrent whose Dec 21 workflow died (FAILED) after source_cleanup_disabled.
  const rejected = await createTorrentWithAttempt({
    infoHash: "1".repeat(40),
    torrentState: "seeding",
    attemptState: "rejected",
    cleanupEvaluation: {
      schemaVersion: 1,
      phase: "evaluation",
      status: "protected",
      reason: "source_cleanup_disabled",
      evaluatedAt: "2026-12-21T00:00:00.000Z",
      observedAt: "2026-12-21T00:00:00.000Z",
      recoveryEpoch: 0,
      ownershipEpoch: 0,
      policyDigest: "old",
      observationDigest: "old",
      databaseDigest: "old",
    },
  });
  const failedOpId = await serializable(db, (tx) =>
    queueOperation(tx, {
      key: `seed:${rejected.id}`,
      kind: "maintain_torrent",
      targetId: rejected.id,
      payload: { torrentId: rejected.id },
    }),
  );
  await db.outboxCommand.update({
    where: { operationId: failedOpId },
    data: { dispatchedAt: new Date("2026-12-21T00:00:00Z") },
  });

  // 2. Obsolete torrent whose workflow expired out of Temporal retention (describeWorkflow -> null).
  const obsolete = await createTorrentWithAttempt({
    infoHash: "2".repeat(40),
    torrentState: "seeding",
    attemptState: "obsolete",
  });
  const expiredOpId = await serializable(db, (tx) =>
    queueOperation(tx, {
      key: `seed:${obsolete.id}`,
      kind: "maintain_torrent",
      targetId: obsolete.id,
      payload: { torrentId: obsolete.id },
    }),
  );
  await db.outboxCommand.update({
    where: { operationId: expiredOpId },
    data: { dispatchedAt: new Date("2026-12-21T00:00:00Z") },
  });

  // 3. Running torrent: must NOT be duplicated.
  const running = await createTorrentWithAttempt({
    infoHash: "3".repeat(40),
    torrentState: "seeding",
    attemptState: "completed",
  });
  const runningOpId = await serializable(db, (tx) =>
    queueOperation(tx, {
      key: `seed:${running.id}`,
      kind: "maintain_torrent",
      targetId: running.id,
      payload: { torrentId: running.id },
    }),
  );
  await db.outboxCommand.update({
    where: { operationId: runningOpId },
    data: { dispatchedAt: new Date() },
  });

  // 4. Owned seeding torrent with no maintain_torrent operation yet: queues initial seed:<id>.
  const missingOp = await createTorrentWithAttempt({
    infoHash: "4".repeat(40),
    torrentState: "seeding",
    attemptState: "failed",
  });

  // 5. Removed torrent: must NOT be restarted.
  const removed = await createTorrentWithAttempt({
    infoHash: "5".repeat(40),
    torrentState: "removed",
    attemptState: "completed",
  });

  const ctx = emptyQbitContext();
  ctx.describeWorkflow = async (id) => {
    if (id === `media-operation-${failedOpId}`)
      return { status: "FAILED", runId: "dead-run" };
    if (id === `media-operation-${expiredOpId}`) return null;
    if (id === `media-operation-${runningOpId}`)
      return { status: "RUNNING", runId: "live-run" };
    return { status: "RUNNING", runId: "other" };
  };

  await sweepAllDownloads(ctx);
  // Second sweep while recovery outbox entries are still undispatched must be a no-op.
  await sweepAllDownloads(ctx);

  const rejectedOps = await db.operation.findMany({
    where: { targetId: rejected.id, kind: "maintain_torrent" },
    orderBy: { createdAt: "asc" },
  });
  expect(rejectedOps.map((op) => op.idempotencyKey)).toEqual([
    `seed:${rejected.id}`,
    `seed-recover:${rejected.id}:${failedOpId}`,
  ]);

  const obsoleteOps = await db.operation.findMany({
    where: { targetId: obsolete.id, kind: "maintain_torrent" },
    orderBy: { createdAt: "asc" },
  });
  expect(obsoleteOps.map((op) => op.idempotencyKey)).toEqual([
    `seed:${obsolete.id}`,
    `seed-recover:${obsolete.id}:${expiredOpId}`,
  ]);

  const missingOps = await db.operation.findMany({
    where: { targetId: missingOp.id, kind: "maintain_torrent" },
  });
  expect(missingOps.map((op) => op.idempotencyKey)).toEqual([
    `seed:${missingOp.id}`,
  ]);

  expect(
    await db.operation.count({
      where: { targetId: running.id, kind: "maintain_torrent" },
    }),
  ).toBe(1);
  expect(
    await db.operation.count({
      where: { targetId: removed.id, kind: "maintain_torrent" },
    }),
  ).toBe(0);
});
