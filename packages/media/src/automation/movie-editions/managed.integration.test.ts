import { expect, test } from "vitest";
import { readFile } from "node:fs/promises";
import { automationTestHarness } from "#testing/automation.ts";
import { testPlexBindingExecution } from "#testing/plex-binding-execution.ts";
import { MovieEditionKeySchema } from "#shared/movie-editions/registry.ts";
import { createHash } from "node:crypto";
import { z } from "zod";
import { authenticateMovieFixtureOwner } from "#testing/movie-workflow/owner-pin.ts";
import { PrismaMediaApplication } from "#infrastructure/media-service.ts";
import { moviePublicTargetAssetV4 } from "#infrastructure/movie-editions/lifecycle/public/public-asset.ts";
import { transferMovieFixture } from "#testing/movie-workflow/upgrade-fixture.ts";
import {
  assertManagedAcquisitionCounts,
  movieUpgradeVideoHooks,
  openManagedMovieFixture,
  stagePromoteAndFinishMovieFixture,
} from "./test-support.ts";

const h = automationTestHarness();
const videoHooks = movieUpgradeVideoHooks({ bitrateKbps: 160_000 });

test.each(MovieEditionKeySchema.options)(
  "actual adopted %s policy upgrades without creating personal consent or historical acquisitions",
  async (edition) => {
    const videos = videoHooks.videos();
    const { db, f, selected } = await openManagedMovieFixture(
      h,
      edition,
      videoHooks.trackDirectory,
      videos,
    );
    expect(
      await db.acquisitionAttempt.count({
        where: { mediaIds: { has: f.scope.mediaId } },
      }),
    ).toBe(0);
    const reconcile = await f.movie.reconcileMovieIntentV4(
      f.input,
      testPlexBindingExecution(),
    );
    expect(reconcile, JSON.stringify(reconcile)).toMatchObject({
      status: "acquire",
    });
    if (reconcile.attemptId === null)
      throw new Error(
        "Actual management coordinator omitted its new acquisition",
      );
    const input = {
      schemaVersion: 4 as const,
      operationId: f.input.operationId,
      attemptId: reconcile.attemptId,
      scope: f.scope,
    };
    const attempt = await db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: input.attemptId },
    });
    expect(attempt).toMatchObject({
      sponsorRequestId: null,
      movieEditionChoiceId: null,
      movieEditionChoiceRevision: null,
      movieEditionAuthority: {
        kind: "library_management",
        receiptId: f.receiptId,
      },
      identityEvidence: { schemaVersion: 3 },
    });
    if (edition === "extended_cut") {
      const owner = await authenticateMovieFixtureOwner(
        f.context,
        f.network.actor,
      );
      const service = new PrismaMediaApplication(db, {
        keepDays: 7,
        serverMachineId: "fixture-server",
        movieSectionId: "1",
      });
      const current = await db.libraryAsset.findUniqueOrThrow({
        where: { id: f.asset.id },
        include: { subtitles: true },
      });
      const fallback = {
        ...current,
        properties: {
          ...z.record(z.string(), z.json()).parse(current.properties),
          qualityFallback: true,
        },
      };
      expect(moviePublicTargetAssetV4(fallback, 0, null, true)).toMatchObject({
        properties: { qualityFallback: true },
      });
      expect(moviePublicTargetAssetV4(fallback, 0)).not.toHaveProperty(
        "properties.qualityFallback",
      );
      const legacy = await service.getMovieTargetContextV4(owner, f.scope);
      expect(legacy).not.toHaveProperty("playback");
      expect(legacy).not.toHaveProperty(
        "currentAsset.properties.qualityFallback",
      );
      expect(
        await service.getMovieTargetContextV4(owner, f.scope, false, true),
      ).toMatchObject({
        access: "detail",
        target: { availability: "searching" },
        currentAsset: { id: f.asset.id },
        playback: { playable: true, upgradeInProgress: true },
        progress: { attempts: [{ id: attempt.id, state: "reserved" }] },
      });
    }
    await transferMovieFixture(f, input);
    await stagePromoteAndFinishMovieFixture(f, input);
    await assertManagedAcquisitionCounts(db, f.scope.mediaId, edition);
    const current = await db.assetCoverage.findFirstOrThrow({
      where: { ...selected, current: true },
      include: { asset: true },
    });
    expect(current.asset.path).toBe(f.target);
    expect(
      createHash("sha256")
        .update(await readFile(f.target))
        .digest("hex"),
    ).toBe(createHash("sha256").update(videos.upgrade).digest("hex"));
    expect(
      await db.libraryAsset.findUniqueOrThrow({ where: { id: f.asset.id } }),
    ).toMatchObject({ state: "superseded", owned: true });
    const completed = await db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: input.attemptId },
    });
    if (completed.torrentId === null)
      throw new Error("Completed managed acquisition lost its actual transfer");
    expect(
      await db.torrent.findUniqueOrThrow({
        where: { id: completed.torrentId },
      }),
    ).toMatchObject({ owned: true });
    expect(f.wire.additions()).toBe(1);
  },
);
