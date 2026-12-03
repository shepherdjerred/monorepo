import { afterEach, expect, test } from "vitest";
import { rm } from "node:fs/promises";
import { automationTestHarness } from "#testing/automation.ts";
import { libraryTvBindingFixture } from "#automation/plex-binding/library-tv.test-fixture.ts";
import { verifyLibraryPlexBinding } from "#automation/plex-binding/library.ts";
import { LibraryPlexBindingInputV1Schema } from "#shared/plex-binding/activities.ts";
import { testPlexBindingExecution } from "#testing/plex-binding-execution.ts";
import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { readLibrarySeriesManagement } from "./library-management.ts";
import { lockAcquisitionMedia } from "./locks.ts";
import { lockRuntimeAuthority } from "#infrastructure/handoff/authority.ts";
import { libraryBindingFixture } from "#automation/plex-binding/library.test-fixture.ts";
import {
  expandCatalogCoverage,
  LIBRARY_SERIES_CURSOR,
} from "#automation/reconciliation/library-series.ts";
import type { MediaActor } from "#application/auth.ts";
import { compileQualityGuide } from "#domain/quality-guide/compile.ts";
import guides from "#domain/quality-guide/guide-fixture.json";
import type { Database } from "#infrastructure/database.ts";
import { PrismaMediaApplication } from "#infrastructure/media-service.ts";
import { readLibraryMovieManagement } from "#infrastructure/movie-editions/management/authority.ts";
import { lockMovieCommand } from "#infrastructure/movie-editions/locks.ts";
import { reconcileRetiredQualityProfiles } from "#infrastructure/quality-profiles/reconcile.ts";
import type {
  QualityGuideKind,
  QualityGuideVariant,
} from "#shared/quality-guide/contract.ts";

const h = automationTestHarness();
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

async function bindFixture(
  db: Database,
  {
    receiptId,
    asset,
    context,
  }: Awaited<
    ReturnType<typeof libraryBindingFixture | typeof libraryTvBindingFixture>
  >,
) {
  const idempotencyKey = `library-plex:${receiptId}:${asset.id}:0`;
  const operation = await db.operation.findUniqueOrThrow({
    where: { idempotencyKey },
    select: { payload: true },
  });
  const input = LibraryPlexBindingInputV1Schema.parse(operation.payload);
  return verifyLibraryPlexBinding(context, input, testPlexBindingExecution());
}

async function fixture(monitorSeries = false) {
  const db = h.database();
  const f = await libraryTvBindingFixture(
    db,
    (directory) => directories.push(directory),
    monitorSeries ? { monitorSeries: { includeSpecials: false } } : {},
  );
  // The shared handoff fixture starts with a movie before adopting the TV source.
  await db.mediaIntent.updateMany({
    where: { mediaId: f.media.id, profileId: f.profile.id },
    data: { profileId: null },
  });
  await expect(bindFixture(db, f)).resolves.toEqual({
    status: "verified",
    bindingCount: 2,
  });
  const input = {
    mediaIds: f.episodes.map((episode) => episode.id).sort(),
    epoch: 0,
    access: await f.context.plexAccess("show"),
  };
  const invocation = {
    freshness: testPlexBindingExecution(),
    budget: new PublicationAuthorityReadBudget(),
    access: input.access,
  };
  const read = (
    request: Parameters<typeof readLibrarySeriesManagement>[1] = input,
    readInvocation = invocation,
  ) =>
    db.$transaction(async (tx) => {
      await lockAcquisitionMedia(tx, request.mediaIds);
      if (!(await lockRuntimeAuthority(tx, request.epoch)))
        throw new Error("Actual library ownership missing");
      return readLibrarySeriesManagement(tx, request, readInvocation);
    });
  return { ...f, db, input, invocation, read };
}

test("actual adopted TV policy authorizes complete episode coverage without creating personal requests or torrent history", async () => {
  const f = await fixture();
  const authority = await f.read();
  expect(authority?.proof).toMatchObject({
    kind: "library_series_management",
    seriesId: f.series.id,
    receiptId: f.receiptId,
    actorId: f.network.actor.id,
    profileId: f.profile.id,
    targets: f.input.mediaIds.map((mediaId) => ({ mediaId, generation: 1 })),
  });
  expect(
    await f.db.mediaRequest.count({
      where: { mediaId: { in: [f.series.id, ...f.input.mediaIds] } },
    }),
  ).toBe(0);
  expect(await f.db.acquisitionAttempt.count()).toBe(0);
  expect(await f.db.torrent.count()).toBe(0);
  if (authority === null) throw new Error("Actual adopted policy missing");
  const repeated = await f.read({ ...f.input, expected: authority.proof });
  expect(repeated?.proof).toEqual(authority.proof);
});

test.each(["owner", "root", "leaf"] as const)(
  "changed %s authority protects an existing library management birth",
  async (change) => {
    const f = await fixture();
    const authority = await f.read();
    if (authority === null) throw new Error("Actual adopted policy missing");
    if (change === "owner")
      await f.db.mediaUser.update({
        where: { id: f.network.actor.id },
        data: { restricted: true },
      });
    else if (change === "root")
      await f.db.mediaIntent.upsert({
        where: {
          mediaId_edition: { mediaId: f.series.id, edition: "default" },
        },
        create: { mediaId: f.series.id, generation: 1, monitoring: false },
        update: { generation: { increment: 1 }, monitoring: false },
      });
    else
      await f.db.mediaIntent.update({
        where: {
          mediaId_edition: {
            mediaId: f.input.mediaIds[0] ?? "",
            edition: "default",
          },
        },
        data: { monitoring: false, generation: { increment: 1 } },
      });
    await expect(
      f.read({ ...f.input, expected: authority.proof }),
    ).rejects.toMatchObject({ code: "library_management_unconfirmed" });
    expect(await f.db.acquisitionAttempt.count()).toBe(0);
  },
);

test("library management does not renew original invocation freshness or reset the caller's provenance budget", async () => {
  const f = await fixture();
  f.invocation.budget.consume(99);
  await expect(f.read()).rejects.toThrow("100 total queried records");
  const expired = {
    ...f.invocation,
    freshness: {
      expiresAtMs: 0,
      assertActive: () => {
        throw new Error("Original SDK expired");
      },
    },
  };
  await expect(
    readLibrarySeriesManagement(f.db, f.input, expired),
  ).rejects.toThrow("Original SDK expired");
});

async function managedProfile(
  db: Database,
  kind: QualityGuideKind,
  variant: QualityGuideVariant = "trash",
) {
  const { rules } = compileQualityGuide(
    kind,
    {
      revision: guides.revision,
      committedAt: guides.committedAt,
      ...guides.sources[kind],
    },
    {},
    variant,
  );
  const version = 1;
  return db.qualityProfile.create({
    data: {
      name: `${variant} ${kind}`,
      version,
      rules,
      versions: { create: { version, rules } },
    },
  });
}

async function migrateAdoptedProfile(
  db: Database,
  actor: MediaActor,
  legacy: { id: string; version: number },
  kind: QualityGuideKind,
) {
  const replacement = await managedProfile(db, kind);
  const app = new PrismaMediaApplication(db, {
    keepDays: 30,
    serverMachineId: "fixture-server",
  });
  await app.retireProfile(actor, crypto.randomUUID(), legacy.id, {
    expectedVersion: legacy.version,
    replacementId: replacement.id,
    kind,
  });
  await reconcileRetiredQualityProfiles(db);
  return replacement;
}

test.each(["default", "directors_cut"] as const)(
  "a real movie approval follows the designated replacement for the %s edition",
  async (edition) => {
    const db = h.database();
    const f = await libraryBindingFixture(db, edition, (directory) =>
      directories.push(directory),
    );
    await expect(bindFixture(db, f)).resolves.toEqual({
      status: "verified",
      bindingCount: 1,
    });

    const { id: mediaId } = f.network.media;
    const scope = { mediaId, rootMediaId: mediaId, edition } as const;
    const { serverMachineId, sectionId } = await f.context.plexAccess("movie");
    const read = (
      expected?: Parameters<typeof readLibraryMovieManagement>[1]["expected"],
    ) =>
      db.$transaction(async (tx) => {
        await lockMovieCommand(tx, scope);
        expect(await lockRuntimeAuthority(tx, 0)).toBe(true);
        return readLibraryMovieManagement(
          tx,
          {
            scope,
            epoch: 0,
            access: { serverMachineId, movieSectionId: sectionId },
            ...(expected === undefined ? {} : { expected }),
          },
          {
            execution: testPlexBindingExecution(),
            budget: new PublicationAuthorityReadBudget(),
          },
        );
      });
    const original = await read();
    if (original === null) throw new Error("Actual adopted policy missing");
    expect(original.proof.profileId).toBe(f.profile.id);
    const replacement = await migrateAdoptedProfile(
      db,
      f.network.actor,
      f.profile,
      "movie",
    );
    const changed = await read();
    if (changed === null) throw new Error("Migrated adopted policy missing");
    expect(changed.proof).toEqual({
      ...original.proof,
      profileId: replacement.id,
      profileVersionAtCapture: replacement.version,
      targetGenerationAtCapture: original.proof.targetGenerationAtCapture + 1,
    });
    await expect(read(original.proof)).rejects.toMatchObject({
      code: "library_management_unconfirmed",
    });
    const repeated = await read(changed.proof);
    expect(repeated?.proof).toEqual(changed.proof);

    const unrelated = await managedProfile(db, "movie", "standard-1080p");
    await db.mediaIntent.update({
      where: { mediaId_edition: { mediaId, edition } },
      data: { profileId: unrelated.id, generation: { increment: 1 } },
    });
    await expect(read()).rejects.toMatchObject({
      code: "library_management_unconfirmed",
    });
    if (edition === "default") {
      const app = new PrismaMediaApplication(db, {
        keepDays: 30,
        serverMachineId: "fixture-server",
      });
      const media = await db.mediaItem.findUniqueOrThrow({
        where: { id: mediaId },
      });
      await app.assignProfile(f.network.actor, crypto.randomUUID(), mediaId, {
        expectedVersion: media.version,
        profileId: unrelated.id,
      });
      const selected = await read();
      expect(selected?.proof).toMatchObject({
        receiptId: changed.proof.receiptId,
        selectionHash: changed.proof.selectionHash,
        profileId: unrelated.id,
        profileVersionAtCapture: unrelated.version,
      });
      await expect(read(changed.proof)).rejects.toMatchObject({
        code: "library_management_unconfirmed",
      });
    }
  },
);

async function projectLibraryEpisode(
  f: Awaited<ReturnType<typeof fixture>>,
  episodeNumber: number,
) {
  const episode = await f.db.mediaItem.create({
    data: {
      title: "Later catalog episode",
      kind: "episode",
      parentId: f.series.id,
      seasonNumber: 2,
      episodeNumber,
    },
  });
  const operation = await f.db.operation.create({
    data: {
      kind: "expand_catalog_requests",
      targetId: f.series.id,
      payload: {},
    },
  });
  expect(
    await expandCatalogCoverage(f.context, {
      operationId: operation.id,
      mediaId: f.series.id,
      cursor: `${LIBRARY_SERIES_CURSOR}start`,
    }),
  ).toEqual({ processed: f.episodes.length + episodeNumber, nextCursor: null });
  return { ...f.input, mediaIds: [episode.id] };
}

test.each([false, true])(
  "an adopted TV approval follows its designated profile (future coverage=%s)",
  async (monitorSeries) => {
    const f = await fixture(monitorSeries);
    const input = monitorSeries ? await projectLibraryEpisode(f, 1) : f.input;
    const original = await f.read(input);
    if (original === null || original.proof.schemaVersion === 3)
      throw new Error("Actual single adopted policy missing");
    expect(original.proof).toMatchObject({
      schemaVersion: monitorSeries ? 2 : 1,
      profileId: f.profile.id,
    });
    const replacement = await migrateAdoptedProfile(
      f.db,
      f.network.actor,
      f.profile,
      "series",
    );
    const migrated = await f.read(input);
    if (migrated === null) throw new Error("Migrated adopted policy missing");
    expect(migrated.proof).toMatchObject({
      receiptId: f.receiptId,
      selectionHash: original.proof.selectionHash,
      profileId: replacement.id,
      profileVersionAtCapture: replacement.version,
      targets: original.proof.targets.map(({ mediaId, generation }) => ({
        mediaId,
        generation: generation + 1,
      })),
    });
    await expect(
      f.read({ ...input, expected: original.proof }),
    ).rejects.toMatchObject({ code: "library_management_unconfirmed" });
    const repeated = await f.read({ ...input, expected: migrated.proof });
    expect(repeated?.proof).toEqual(migrated.proof);
    if (monitorSeries) {
      const future = await projectLibraryEpisode(f, 2);
      const projected = await f.read(future);
      expect(projected?.proof).toMatchObject({
        schemaVersion: 2,
        receiptId: f.receiptId,
        profileId: replacement.id,
        targets: [{ mediaId: future.mediaIds[0], generation: 1 }],
      });
    }

    const unrelated = await managedProfile(f.db, "series", "standard-4k");
    await f.db.mediaIntent.updateMany({
      where: { mediaId: { in: [f.series.id, ...input.mediaIds] } },
      data: { profileId: unrelated.id, generation: { increment: 1 } },
    });
    await expect(f.read(input)).rejects.toMatchObject({
      code: "library_management_unconfirmed",
    });
  },
);

test("an adopted series keeps each projected episode on its authorized profile when the series choice changes", async () => {
  const f = await fixture(true);
  const retiredSuccessor = await migrateAdoptedProfile(
    f.db,
    f.network.actor,
    f.profile,
    "series",
  );
  const migratedEpisode = await projectLibraryEpisode(f, 1);
  const app = new PrismaMediaApplication(f.db, {
    keepDays: 30,
    serverMachineId: "fixture-server",
  });
  async function choose(mediaId: string, profileId: string) {
    const { version } = await f.db.mediaItem.findUniqueOrThrow({
      where: { id: mediaId },
    });
    await app.assignProfile(f.network.actor, crypto.randomUUID(), mediaId, {
      expectedVersion: version,
      profileId,
    });
  }
  const first = await managedProfile(f.db, "series", "standard-1080p");
  await choose(f.series.id, first.id);
  const firstEpisode = await projectLibraryEpisode(f, 2);
  await expect(f.read(firstEpisode)).resolves.toMatchObject({
    proof: { profileId: first.id },
  });
  const second = await managedProfile(f.db, "series", "standard-4k");
  await choose(f.series.id, second.id);
  const secondEpisode = await projectLibraryEpisode(f, 3);
  const read = (episode: typeof firstEpisode) =>
    f.read(episode, {
      ...f.invocation,
      budget: new PublicationAuthorityReadBudget(),
    });
  await expect(read(secondEpisode)).resolves.toMatchObject({
    proof: { profileId: second.id },
  });
  await expect(read(migratedEpisode)).resolves.toMatchObject({
    proof: { profileId: retiredSuccessor.id },
  });
  await expect(read(firstEpisode)).resolves.toMatchObject({
    proof: { profileId: first.id },
  });
  // An explicit episode choice takes precedence over its earlier projection.
  const leafId = firstEpisode.mediaIds[0];
  if (leafId === undefined) throw new Error("First projected episode missing");
  await choose(leafId, second.id);
  await expect(read(firstEpisode)).resolves.toMatchObject({
    proof: { profileId: second.id },
  });
  await f.db.mediaIntent.update({
    where: { mediaId_edition: { mediaId: leafId, edition: "default" } },
    data: { profileId: first.id, generation: { increment: 1 } },
  });
  await expect(read(firstEpisode)).rejects.toMatchObject({
    code: "library_management_unconfirmed",
  });
});
