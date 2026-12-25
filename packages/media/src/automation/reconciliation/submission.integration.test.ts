import { expect, test } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { createAcquisitionActivities } from "#automation/acquisition.ts";
import { PrismaMediaCommands } from "#infrastructure/commands.ts";
import { createPublicationActivities } from "#automation/publication.ts";
import { setTimeout } from "node:timers/promises";
import { plexBindingFixture } from "#testing/plex-binding-fixture.ts";
import { rm } from "node:fs/promises";

const { database, context, fixture } = automationTestHarness();

/** A torrent client that lists what was added to it. */
function torrentClient(infoHash: string, beforeAdded: () => Promise<void>) {
  let adds = 0;
  let added: Record<string, unknown> | null = null;
  return {
    adds: () => adds,
    respond: async (url: URL, init: RequestInit) => {
      if (url.pathname.endsWith("/auth/login"))
        return new Response("Ok.", {
          headers: { "Set-Cookie": "SID=fixture; HttpOnly" },
        });
      if (url.pathname.endsWith("/torrents/info"))
        return Response.json(added === null ? [] : [added]);
      if (!url.pathname.endsWith("/torrents/add")) return new Response("Ok.");
      adds++;
      await beforeAdded();
      if (!(init.body instanceof URLSearchParams))
        throw new TypeError("Expected form");
      added = {
        hash: infoHash,
        infohash_v1: infoHash,
        infohash_v2: "",
        tags: init.body.get("tags"),
        save_path: init.body.get("savepath"),
        content_path: `${String(init.body.get("savepath"))}/fixture.mkv`,
        name: "fixture",
        state: "downloading",
        category: "media",
        progress: 0,
        ratio: 0,
        seeding_time: 0,
        size: 1000,
        ratio_limit: -1,
        seeding_time_limit: -1,
        inactive_seeding_time_limit: -1,
        max_ratio: -1,
        max_seeding_time: -1,
        max_inactive_seeding_time: -1,
        share_limit_action: "Stop",
        auto_tmm: false,
        force_start: false,
      };
      return Response.json({
        added_torrent_ids: [infoHash],
        success_count: 1,
        failure_count: 0,
        pending_count: 0,
      });
    },
  };
}

test("retrying a download whose files are staged keeps it staged", async () => {
  const f = await fixture();
  const db = database();
  const qbittorrent = torrentClient(f.source.infoHash, () => Promise.resolve());
  const activities = createAcquisitionActivities(context(qbittorrent.respond));
  const { attemptId } = await activities.reconcileMediaIntent(f.input);
  if (attemptId === null) throw new Error("Reservation absent");
  const input = { operationId: f.input.operationId, attemptId };
  const attempt = () =>
    db.acquisitionAttempt.findUniqueOrThrow({ where: { id: attemptId } });
  expect(await activities.submitMediaTorrent(input)).toMatchObject({
    status: "submitted",
  });
  expect(await attempt()).toMatchObject({ state: "downloading" });
  await db.acquisitionAttempt.update({
    where: { id: attemptId },
    data: { state: "validating" },
  });
  expect(await activities.submitMediaTorrent(input)).toMatchObject({
    status: "submitted",
  });
  expect(await attempt()).toMatchObject({ state: "validating" });
  expect(qbittorrent.adds()).toBe(1);
});

test("cancellation cannot commit between the final authority guard and the external add", async () => {
  const f = await fixture();
  const db = database();
  const claim = await db.mediaRequest.findUniqueOrThrow({
    where: {
      userId_mediaId_edition: {
        edition: "default",
        userId: f.user.id,
        mediaId: f.media.id,
      },
    },
  });
  const entered = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const qbittorrent = torrentClient(f.source.infoHash, async () => {
    entered.resolve(undefined);
    await release.promise;
  });
  const ctx = context(qbittorrent.respond);
  const activities = createAcquisitionActivities(ctx);
  const reservation = await activities.reconcileMediaIntent(f.input);
  if (reservation.attemptId === null) throw new Error("Reservation absent");
  const submitted = activities.submitMediaTorrent({
    operationId: f.input.operationId,
    attemptId: reservation.attemptId,
  });
  await entered.promise;
  let cancelled = false;
  const cancel = async () => {
    await new PrismaMediaCommands(db, { keepDays: 30 }).cancelRequest(
      f.user,
      crypto.randomUUID(),
      claim.id,
      claim.version,
    );
    cancelled = true;
  };
  const cancellation = cancel();
  try {
    await setTimeout(20);
    expect(cancelled).toBe(false);
  } finally {
    release.resolve(undefined);
  }
  await Promise.all([submitted, cancellation]);
  expect(qbittorrent.adds()).toBe(1);
  expect(
    await db.mediaRequest.findUniqueOrThrow({ where: { id: claim.id } }),
  ).toMatchObject({ active: false });
  const torrent = await db.torrent.findUniqueOrThrow({
    where: { infoHash: f.source.infoHash },
  });
  expect(
    await db.operation.count({
      where: { idempotencyKey: `seed:${torrent.id}` },
    }),
  ).toBe(1);
});

test("cancellation during qBit lookup revokes the final submission authority", async () => {
  const f = await fixture();
  const db = database();
  const claim = await db.mediaRequest.findUniqueOrThrow({
    where: {
      userId_mediaId_edition: {
        edition: "default",
        userId: f.user.id,
        mediaId: f.media.id,
      },
    },
  });
  let adds = 0;
  const ctx = context(async (url) => {
    if (url.pathname.endsWith("/auth/login"))
      return new Response("Ok.", {
        headers: { "Set-Cookie": "SID=fixture; HttpOnly" },
      });
    if (url.pathname.endsWith("/torrents/info")) {
      await new PrismaMediaCommands(db, { keepDays: 30 }).cancelRequest(
        f.user,
        crypto.randomUUID(),
        claim.id,
        claim.version,
      );
      return Response.json([]);
    }
    if (url.pathname.endsWith("/torrents/add")) adds++;
    return new Response("Ok.");
  });
  const activities = createAcquisitionActivities(ctx);
  const reservation = await activities.reconcileMediaIntent(f.input);
  if (reservation.attemptId === null) throw new Error("Reservation absent");
  const original = await db.acquisitionAttempt.findUniqueOrThrow({
    where: { id: reservation.attemptId },
  });
  expect(
    await activities.submitMediaTorrent({
      operationId: f.input.operationId,
      attemptId: reservation.attemptId,
    }),
  ).toEqual({ status: "obsolete", reason: "intent_changed" });
  expect(adds).toBe(0);
  expect(
    await db.torrent.count({ where: { infoHash: f.source.infoHash } }),
  ).toBe(0);
  expect(
    await db.mediaRequest.findUniqueOrThrow({ where: { id: claim.id } }),
  ).toMatchObject({
    active: false,
    direct: false,
    excluded: true,
    version: claim.version + 1,
  });
  const current = await db.acquisitionAttempt.findUniqueOrThrow({
    where: { id: original.id },
  });
  expect(current.state).toBe("cancelled");
});

test.each([false, true])(
  "a restore epoch fences unfinished publication while preserving completed receipt readback (completed=%s)",
  async (completed) => {
    const f = await plexBindingFixture(database(), context(), {
      publicationPending: true,
    });
    try {
      const ctx = f.context;
      if (completed)
        expect(
          await createPublicationActivities(ctx).publishMediaToPlex(
            f.published.input,
          ),
        ).toEqual({ status: "available", reason: null });
      const callsBeforeRestore = [...f.calls];
      await database().mediaRuntimeState.update({
        where: { id: "singleton" },
        data: {
          mode: "active",
          recoveryEpoch: { increment: 1 },
          version: { increment: 1 },
        },
      });
      const input = {
        operationId: f.published.input.operationId,
        attemptId: f.published.attempt.id,
      };
      expect(
        await createPublicationActivities(ctx).publishMediaToPlex(input),
      ).toEqual(
        completed
          ? { status: "available", reason: null }
          : { status: "blocked", reason: "recovery_epoch_changed" },
      );
      await expect(
        createPublicationActivities(ctx).finalizeMediaAcquisition(input),
      ).rejects.toThrow("Finalization ownership authority changed");
      expect(f.calls).toEqual(callsBeforeRestore);
      expect(
        await database().acquisitionAttempt.findUniqueOrThrow({
          where: { id: input.attemptId },
        }),
      ).toMatchObject({ recoveryEpoch: 0, state: "imported" });
    } finally {
      await rm(f.files.directory, { recursive: true, force: true });
    }
  },
);
