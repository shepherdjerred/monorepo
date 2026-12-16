import { expect, test, vi } from "vitest";
import { z } from "zod";
import { readFile } from "node:fs/promises";
import { sweepDownloads } from "#automation/reconciliation/downloads.ts";
import { createOutboxActivities } from "#automation/store.ts";
import { StoredTorrentObservationSchema } from "#integrations/qbittorrent.ts";
import { createAcquiredMovieUpgradeFixture } from "#testing/movie-workflow/upgrade-fixture.ts";
import { movieVideoFixture } from "#testing/movie-video.ts";
import { testPlexBindingExecution } from "#testing/plex-binding-execution.ts";

test.each([
  { edition: "default", stale: false },
  { edition: "extended_cut", stale: false },
  { edition: "default", stale: true },
] as const)(
  "a missing partial upgrade can restart only with a verified Plex predecessor (%j)",
  async ({ edition, stale }) => {
    const original = await movieVideoFixture();
    const f = await createAcquiredMovieUpgradeFixture(edition, {
      original,
      upgrade: await movieVideoFixture(3840),
    });
    try {
      const { db, qbittorrent } = f.context;
      const priorTorrent = await db.torrent.findUniqueOrThrow({
        where: { id: z.uuid().parse(f.asset.torrentId) },
      });
      const priorObservation = z
        .object({ torrent: StoredTorrentObservationSchema })
        .parse(priorTorrent.observation);
      const priorAsset = await db.libraryAsset.findUniqueOrThrow({
        where: { id: f.asset.id },
        include: { coverage: true, subtitles: { orderBy: { id: "asc" } } },
      });
      const target = { mediaId: f.scope.mediaId, edition };
      const where = { mediaId_edition: target };
      const binding = await db.plexBindingCurrent.findUniqueOrThrow({ where });
      const reserved = await f.movie.reconcileMovieIntentV4(
        f.input,
        testPlexBindingExecution(),
      );
      const attemptId = z.uuid().parse(reserved.attemptId);
      const input = {
        schemaVersion: 4 as const,
        scope: f.scope,
        operationId: f.input.operationId,
        attemptId,
      };
      expect(
        await f.movie.submitMovieTorrentV4(input, testPlexBindingExecution()),
      ).toMatchObject({ status: "submitted" });
      const observed = await qbittorrent.listAll(
        testPlexBindingExecution().signal,
      );
      const transfer = observed[0];
      if (transfer === undefined) throw new Error("Upgrade did not start");
      vi.spyOn(qbittorrent, "listAll")
        .mockResolvedValueOnce([
          { ...transfer, state: "downloading", progress: 0.25 },
          priorObservation.torrent,
        ])
        .mockResolvedValue([priorObservation.torrent]);
      expect(
        await f.movie.observeMovieAcquisitionV4(
          input,
          testPlexBindingExecution(),
        ),
      ).toMatchObject({ status: "downloading" });
      const missing = await f.movie.observeMovieAcquisitionV4(
        input,
        testPlexBindingExecution(),
      );
      expect(missing).toEqual({ status: "blocked", reason: "torrent_missing" });
      await createOutboxActivities(db, () =>
        Promise.reject(new Error("Unexpected dispatch")),
      ).finishMediaOperation({
        operationId: input.operationId,
        status: "reconciling",
        reason: missing.reason,
      });
      const context = {
        ...f.context,
        describeWorkflow: (id: string) =>
          Promise.resolve({
            status: "COMPLETED" as const,
            runId: `closed:${id}`,
          }),
      };
      if (stale) {
        await db.libraryAsset.update({
          where: { id: f.asset.id },
          data: { version: { increment: 1 } },
        });
        await sweepDownloads(context, null);
        expect(
          await db.acquisitionReservation.findUnique({ where }),
        ).toMatchObject({ attemptId });
        expect(
          await db.acquisitionAttempt.findUniqueOrThrow({
            where: { id: attemptId },
            include: { torrent: true },
          }),
        ).toMatchObject({
          state: "downloading",
          torrent: { state: "downloading", owned: true },
        });
        expect(
          await db.operation.findUnique({
            where: {
              idempotencyKey: `movie-missing-rediscover-v4:${attemptId}`,
            },
          }),
        ).toBeNull();
        expect(await readFile(f.target)).toEqual(Buffer.from(original));
        return;
      }
      await sweepDownloads(context, null);
      await sweepDownloads(context, null);
      expect(await db.acquisitionReservation.findUnique({ where })).toBeNull();
      expect(
        await db.acquisitionAttempt.findUniqueOrThrow({
          where: { id: attemptId },
          include: { torrent: true },
        }),
      ).toMatchObject({
        state: "obsolete",
        torrent: { state: "missing", owned: true },
      });
      expect(await db.mediaIntent.findUniqueOrThrow({ where })).toMatchObject({
        availability: "available",
        generation: f.input.generation,
      });
      if (edition === "default")
        expect(
          await db.mediaItem.findUniqueOrThrow({
            where: { id: f.scope.mediaId },
          }),
        ).toMatchObject({ availability: "available" });
      expect(await db.plexBindingCurrent.findUniqueOrThrow({ where })).toEqual(
        binding,
      );
      expect(
        await db.torrent.findUniqueOrThrow({ where: { id: priorTorrent.id } }),
      ).toEqual(priorTorrent);
      expect(
        await db.libraryAsset.findUniqueOrThrow({
          where: { id: f.asset.id },
          include: { coverage: true, subtitles: { orderBy: { id: "asc" } } },
        }),
      ).toEqual(priorAsset);
      expect(await readFile(f.target)).toEqual(Buffer.from(original));
      expect(
        await db.operation.findUniqueOrThrow({
          where: { idempotencyKey: `movie-missing-rediscover-v4:${attemptId}` },
        }),
      ).toMatchObject({
        status: "queued",
        kind: "reconcile_movie_edition_v4",
        payload: { scope: f.scope, generation: f.input.generation },
      });
      expect(f.wire.additions()).toBe(1);
      expect(f.wire.control.deletes).toBe(0);
    } finally {
      await f.close();
    }
  },
  60_000,
);
