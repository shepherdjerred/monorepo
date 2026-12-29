import { rm } from "node:fs/promises";
import { afterAll, expect, test } from "vitest";
import { createPublicationActivities } from "./publication.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { mappedPublicationFixture } from "./publication-proof/test-fixture.ts";
import { sharedTvFileFixture } from "#testing/shared-tv-fixture.ts";
import { preparePhysicalPublication } from "#testing/plex-binding-fixture.ts";
import { retentionPlexContext } from "./retention/fixtures/plex.ts";
import { prepareBoundRetention } from "./retention/lifecycle.test-fixture.ts";
import { seedFixtureReleasedEpisodes } from "#testing/retention-interest.ts";
import { createMediaFileActivities } from "./files/activities.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import { RequestInterestCommands } from "#infrastructure/request-interest/commands.ts";
import { grantTestRequesterAccess } from "#testing/authority.ts";

const { database, context } = automationTestHarness();
const directories: string[] = [];
afterAll(async () => {
  for (const directory of directories)
    await rm(directory, { recursive: true, force: true });
});

test.each(["acquisition", "restore", "parallel acquisition"])(
  "Plex %s publication verifies all episodes sharing one file",
  async (mode) => {
    const db = database();
    const files = await sharedTvFileFixture(db, mappedPublicationFixture);
    directories.push(files.directory);
    if (mode === "restore")
      await seedFixtureReleasedEpisodes(db, files.user.id);
    const published = await preparePhysicalPublication(files);
    const mediaIds = published.entry.mediaIds;
    expect(mediaIds).toHaveLength(2);
    const transport = await retentionPlexContext(db, context(), mediaIds);
    let network = transport.context;
    const generation = published.entry.generations[files.media.id];
    if (generation === undefined)
      throw new Error("Publication omitted its generation");
    let input: { operationId: string; mediaId: string; generation: number } = {
      operationId: published.input.operationId,
      mediaId: files.media.id,
      generation,
    };
    if (mode === "restore") {
      const bound = await prepareBoundRetention(files, published, context());
      const activities = createMediaFileActivities(files.context);
      expect(
        await activities.quarantineMediaFiles(bound.retention.input),
      ).toEqual({ status: "quarantined" });
      await grantTestRequesterAccess(db, files.user.id, "fixture-server");
      const prior = await db.operation.findMany({
        where: { targetId: files.media.id },
        select: { id: true },
      });
      const claims = await db.mediaRequest.findMany({
        where: {
          mediaId: { in: mediaIds },
          userId: files.user.id,
          edition: "default",
          active: true,
          direct: true,
        },
        orderBy: { mediaId: "asc" },
      });
      expect(claims).toHaveLength(mediaIds.length);
      for (const claim of claims)
        await new RequestInterestCommands(db, { keepDays: 30 }).execute(
          files.user,
          crypto.randomUUID(),
          {
            schemaVersion: 1,
            requestId: claim.id,
            expectedVersion: claim.version,
            expectedInterestRevision: claim.interestRevision,
            action: "continue",
          },
        );
      const command = await db.operation.findFirstOrThrow({
        where: {
          kind: "restore_media",
          targetId: files.media.id,
          id: { notIn: prior.map((row) => row.id) },
        },
      });
      const intent = await db.mediaIntent.findUniqueOrThrow({
        where: targetWhere(defaultScope(files.media.id)),
      });
      input = {
        mediaId: files.media.id,
        operationId: command.id,
        generation: intent.generation,
      };
      expect(await activities.restoreMediaFiles(input)).toEqual({
        status: "restored",
      });
      network = bound.context;
    }
    const priorIntents = await db.mediaIntent.findMany({
      where: { mediaId: { in: mediaIds }, edition: "default" },
    });
    const activities = createPublicationActivities(network);
    expect(
      mode === "restore"
        ? await activities.publishRestoredMedia(input)
        : await activities.publishMediaToPlex(published.input),
    ).toEqual({ status: "available", reason: null });
    expect(
      await db.mediaItem.count({
        where: { id: { in: mediaIds }, availability: "available" },
      }),
    ).toBe(2);
    const currentIntents = await db.mediaIntent.findMany({
      where: { mediaId: { in: mediaIds }, edition: "default" },
    });
    for (const prior of priorIntents)
      expect(
        currentIntents.find((intent) => intent.mediaId === prior.mediaId),
      ).toMatchObject({
        availability: "available",
        generation: prior.generation,
        version: prior.version,
      });
    expect(
      await db.plexBinding.count({
        where: { mediaId: { in: mediaIds } },
      }),
    ).toBeGreaterThanOrEqual(2);
    if (mode === "restore")
      expect(
        await db.operation.findUniqueOrThrow({
          where: { id: input.operationId },
        }),
      ).toMatchObject({
        result: {
          restoreReceipt: { mediaIds: expect.arrayContaining(mediaIds) },
          plexScan: { sectionId: "2" },
        },
      });
  },
);

test("a correct Plex path with the wrong canonical movie identity stays unavailable", async () => {
  const db = database();
  const files = await mappedPublicationFixture(db);
  directories.push(files.directory);
  const published = await preparePhysicalPublication(files);
  const transport = await retentionPlexContext(
    db,
    context(),
    published.entry.mediaIds,
  );
  const item = transport.items.get(files.media.id);
  if (item === undefined)
    throw new Error("Physical publication omitted its Plex item");
  item.Guid = [{ id: `tmdb://${String((files.media.tmdbId ?? 0) + 1)}` }];
  expect(
    await createPublicationActivities(transport.context).publishMediaToPlex(
      published.input,
    ),
  ).toEqual({
    status: "blocked",
    reason: "metadata_changed",
  });
  expect(
    await db.mediaItem.findUniqueOrThrow({ where: { id: files.media.id } }),
  ).toMatchObject({ availability: "importing" });
  expect(
    await db.plexBinding.count({
      where: { mediaId: files.media.id },
    }),
  ).toBe(0);
});

test("Plex verification cannot mark a concurrently quarantined asset available", async () => {
  const db = database();
  const files = await mappedPublicationFixture(db);
  directories.push(files.directory);
  const published = await preparePhysicalPublication(files);
  const transport = await retentionPlexContext(
    db,
    context(),
    published.entry.mediaIds,
  );
  let changed = false;
  transport.state.beforeMetadata = async () => {
    if (changed) return;
    changed = true;
    await db.libraryAsset.update({
      where: { id: published.entry.assetId },
      data: { state: "quarantined", version: { increment: 1 } },
    });
    await db.mediaItem.update({
      where: { id: files.media.id },
      data: { availability: "quarantined" },
    });
  };
  const result = await createPublicationActivities(
    transport.context,
  ).publishMediaToPlex(published.input);
  expect(changed).toBe(true);
  expect(result).toEqual({ status: "blocked", reason: "ownership_changed" });
  expect(
    await db.mediaItem.findUniqueOrThrow({ where: { id: files.media.id } }),
  ).toMatchObject({ availability: "quarantined" });
  expect(
    await db.plexBinding.count({
      where: { mediaId: files.media.id },
    }),
  ).toBe(0);
});

test("partial cour publication verifies only plan-covered episodes and finalization mirrors released uncovered intents to wanted", async () => {
  const db = database();
  const files = await sharedTvFileFixture(db, mappedPublicationFixture);
  directories.push(files.directory);
  const published = await preparePhysicalPublication(files);
  const coveredMediaIds = published.entry.mediaIds;
  expect(coveredMediaIds).toHaveLength(2);
  const uncoveredDownloading = await db.mediaItem.create({
    data: {
      parentId: files.media.parentId,
      kind: "episode",
      title: "Cour 2 Downloading Episode",
      seasonNumber: 1,
      episodeNumber: 25,
      availability: "downloading",
    },
  });
  const uncoveredAvailable = await db.mediaItem.create({
    data: {
      parentId: files.media.parentId,
      kind: "episode",
      title: "Cour 2 Already Available Episode",
      seasonNumber: 1,
      episodeNumber: 26,
      availability: "available",
    },
  });
  await db.mediaIntent.createMany({
    data: [
      {
        mediaId: uncoveredDownloading.id,
        edition: "default",
        editionRootId: files.media.parentId,
        availability: "downloading",
        generation: 0,
      },
      {
        mediaId: uncoveredAvailable.id,
        edition: "default",
        editionRootId: files.media.parentId,
        availability: "available",
        generation: 0,
      },
    ],
  });
  await db.acquisitionAttempt.update({
    where: { id: published.attempt.id },
    data: {
      mediaIds: [
        ...coveredMediaIds,
        uncoveredDownloading.id,
        uncoveredAvailable.id,
      ],
      generations: {
        ...published.entry.generations,
        [uncoveredDownloading.id]: 0,
        [uncoveredAvailable.id]: 0,
      },
    },
  });
  await db.acquisitionReservation.createMany({
    data: [
      {
        mediaId: uncoveredDownloading.id,
        edition: "default",
        attemptId: published.attempt.id,
        generation: 0,
      },
      {
        mediaId: uncoveredAvailable.id,
        edition: "default",
        attemptId: published.attempt.id,
        generation: 0,
      },
    ],
  });
  const transport = await retentionPlexContext(db, context(), coveredMediaIds);
  const activities = createPublicationActivities(transport.context);
  expect(await activities.publishMediaToPlex(published.input)).toEqual({
    status: "available",
    reason: null,
  });
  expect(
    await db.mediaItem.count({
      where: { id: { in: coveredMediaIds }, availability: "available" },
    }),
  ).toBe(2);
  expect(
    await db.mediaItem.findUniqueOrThrow({
      where: { id: uncoveredDownloading.id },
    }),
  ).toMatchObject({ availability: "downloading" });

  await activities.finalizeMediaAcquisition(published.input);

  expect(
    await db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: published.attempt.id },
    }),
  ).toMatchObject({ state: "completed" });
  expect(
    await db.acquisitionReservation.count({
      where: { attemptId: published.attempt.id },
    }),
  ).toBe(0);
  expect(
    await db.mediaItem.findUniqueOrThrow({
      where: { id: uncoveredDownloading.id },
    }),
  ).toMatchObject({ availability: "wanted" });
  expect(
    await db.mediaIntent.findUniqueOrThrow({
      where: targetWhere(defaultScope(uncoveredDownloading.id)),
    }),
  ).toMatchObject({ availability: "wanted" });
  expect(
    await db.mediaItem.findUniqueOrThrow({
      where: { id: uncoveredAvailable.id },
    }),
  ).toMatchObject({ availability: "available" });
  expect(
    await db.mediaIntent.findUniqueOrThrow({
      where: targetWhere(defaultScope(uncoveredAvailable.id)),
    }),
  ).toMatchObject({ availability: "available" });
});
