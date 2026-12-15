import { randomBytes } from "node:crypto";
import { expect } from "vitest";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { testPlexBindingExecution } from "#testing/plex-binding-execution.ts";
import { testPublicationExecution } from "#testing/publication-execution.ts";
import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import {
  grantTestLease,
  grantTestRequesterAccess,
} from "#testing/authority.ts";
import { createAutomationTestContext } from "#testing/automation.ts";
import { movieVideoFixture } from "#testing/movie-video.ts";
import { requestTestMovieV4 } from "#testing/movie-v4.ts";
import { CredentialCipher } from "#application/security.ts";
import { createMovieNetworkFacetV4 } from "#automation/movie-editions/activities.ts";
import { createMovieFileFacetV4 } from "#automation/files/movie-editions/activities.ts";
import { captionProviderFixture } from "#automation/movie-editions/notifications/caption-provider.test-fixture.ts";
import {
  createOutboxActivities,
  type WorkflowStarter,
} from "#automation/store.ts";
import type { MovieEditionKey } from "#shared/movie-editions/registry.ts";
import { movieWorkflowFiles } from "./files.ts";
import { movieWorkflowWire } from "./wire.ts";
import { createMovieWatchFacetV4 } from "#automation/plex-events/movie-activities.ts";
import { PrismaPlexEventIngress } from "#infrastructure/plex-events/ingress.ts";
import { ObserveMoviePlexHintV4Schema } from "#shared/plex-events/contract.ts";
import type { Database } from "#infrastructure/database.ts";

export async function promoteMovieAcquisitionV4(
  movie: ReturnType<typeof createMovieNetworkFacetV4>,
  fileMovie: ReturnType<typeof createMovieFileFacetV4>,
  input: Parameters<
    ReturnType<typeof createMovieNetworkFacetV4>["submitMovieTorrentV4"]
  >[0],
) {
  expect(
    await movie.submitMovieTorrentV4(input, testPlexBindingExecution()),
  ).toEqual({ status: "submitted", reason: null });
  expect(
    await movie.observeMovieAcquisitionV4(input, testPlexBindingExecution()),
  ).toEqual({ status: "ready", reason: null });
  expect(
    await fileMovie.inspectAndStageMovieV4(input, testPublicationExecution()),
  ).toEqual({ status: "staged" });
  expect(
    await fileMovie.prepareMoviePublicationV4(
      input,
      testPublicationExecution(),
      new PublicationAuthorityReadBudget(),
    ),
  ).toEqual({ status: "prepared" });
  expect(
    await fileMovie.promoteMovieFilesV4(input, testPublicationExecution()),
  ).toEqual({ status: "published" });
}

export function createTestMovieQualityProfile(db: Database, name: string) {
  const rules = {
    qualities: ["WEB-1080p", "WEB-2160p"],
    rejectedCodecs: [],
    requiredAudioLanguages: ["en"],
    minimumBytes: 1,
    maximumBytes: 10_000_000,
    minimumScore: 0,
    tagScores: {},
    cutoffQuality: "WEB-2160p",
    cutoffScore: 0,
  };
  return db.qualityProfile.create({
    data: {
      name,
      rules,
      versions: { create: { version: 0, rules } },
    },
  });
}

/** Full producer journey starts at real consent/outbox, before any attempt, torrent or file publication. */
export async function createMovieWorkflowFixture(
  edition: MovieEditionKey,
  options: {
    missingEnglish?: boolean;
    bytes?: Uint8Array;
    plexAccountId?: string;
    releaseGroup?: string;
  } = {},
) {
  const cluster = await startMediaTestPostgres();
  const db = cluster.database;
  let files: Awaited<ReturnType<typeof movieWorkflowFiles>> | undefined;
  try {
    await grantTestLease(db);
    await db.mediaRuntimeState.update({
      where: { id: "singleton" },
      data: { mode: "active", ownershipConfirmed: true },
    });
    const owner = await db.mediaUser.create({
      data: {
        plexAccountId: crypto.randomUUID(),
        displayName: "Synthetic owner",
        role: "owner",
      },
    });
    const user = await db.mediaUser.create({
      data: {
        plexAccountId: options.plexAccountId ?? crypto.randomUUID(),
        displayName: "Synthetic requester",
      },
    });
    await grantTestRequesterAccess(db, user.id, "fixture-server");
    const media = await db.mediaItem.create({
      data: {
        kind: "movie",
        title: "Workflow Fixture",
        year: 2020,
        tmdbId: 101_010,
        runtimeMinutes: 1,
        originalLanguage: "en",
      },
    });
    const profile = await createTestMovieQualityProfile(
      db,
      "Synthetic movie workflow",
    );
    await db.qualityProfileDefault.create({
      data: { kind: "movie", profileId: profile.id },
    });
    await db.mediaProvider.create({
      data: { id: "knaben", enabled: true, seedingPolicy: { kind: "public" } },
    });
    files = await movieWorkflowFiles(db, owner.id);
    const bytes =
      options.bytes ??
      (options.missingEnglish === true
        ? await movieVideoFixture(1920, [], { speech: true })
        : await movieVideoFixture());
    const wire = movieWorkflowWire(db, {
      mediaId: media.id,
      edition,
      downloads: files.roots.movies.downloads,
      bytes,
      ...(options.releaseGroup === undefined
        ? options.missingEnglish === true
          ? { releaseGroup: "GROUP" }
          : {}
        : { releaseGroup: options.releaseGroup }),
    });
    const context = {
      ...createAutomationTestContext(
        db,
        new CredentialCipher(randomBytes(32).toString("base64")),
      ),
      ...wire,
    };
    const sources =
      options.missingEnglish === true
        ? await captionProviderFixture(context)
        : undefined;
    await db.credential.create({
      data: {
        userId: user.id,
        kind: "plex",
        ciphertext: context.cipher.encrypt(
          JSON.stringify({ serverToken: "synthetic-requester" }),
          `plex:${user.plexAccountId}`,
        ),
      },
    });
    const request = await requestTestMovieV4(db, user, media.id, edition);
    const completion = createOutboxActivities(db, () =>
      Promise.reject(new Error("Completion cannot dispatch")),
    );
    const owned = files;
    return {
      source: { db, files, context, profile, wire, media, user, bytes },
      input: request.input,
      movie: createMovieNetworkFacetV4(context, sources),
      movieWatch: createMovieWatchFacetV4(context, () => Promise.resolve(true)),
      watchOperation: async () => {
        if (edition === "default") return null;
        wire.setWatched(false);
        await new PrismaPlexEventIngress(db, {
          serverMachineId: "fixture-server",
          permittedSections: () => Promise.resolve({ movie: "1", series: "2" }),
        }).accept({
          schemaVersion: 1,
          event: "media.scrobble",
          serverMachineId: "fixture-server",
          sectionId: "1",
          ratingKey: wire.ratingKey,
          mediaKind: "movie",
        });
        const operation = await db.operation.findFirstOrThrow({
          where: { targetId: media.id, kind: "observe_movie_plex_hint_v4" },
        });
        return ObserveMoviePlexHintV4Schema.parse(operation.payload);
      },
      watchEvidence: () =>
        db.watchState.findMany({ where: { mediaId: media.id } }),
      fileMovie: createMovieFileFacetV4(files.context),
      fileContext: files.context,
      finishMediaOperation: completion.finishMediaOperation,
      dispatch: (start: WorkflowStarter) =>
        createOutboxActivities(db, start).dispatchMediaOutbox(),
      captionOperations: () =>
        db.operation.findMany({
          where: {
            kind: "acquire_movie_subtitles_v4",
            payload: { path: ["scope", "mediaId"], equals: media.id },
          },
        }),
      evidence: async () => ({
        operation: await db.operation.findUniqueOrThrow({
          where: { id: request.input.operationId },
          include: { outbox: true },
        }),
        attempts: await db.acquisitionAttempt.findMany({
          where: { mediaIds: { has: media.id } },
          include: { reservations: true, torrent: true },
        }),
        assets: await db.libraryAsset.findMany({
          where: { coverage: { some: { mediaId: media.id, edition } } },
          include: { subtitles: true, coverage: true },
        }),
        binding: await db.plexBindingCurrent.findUnique({
          where: { mediaId_edition: { mediaId: media.id, edition } },
        }),
        outbox: await db.outboxCommand.findMany({
          where: { dispatchedAt: null },
          select: { kind: true },
        }),
        adds: wire.additions(),
      }),
      close: async () => {
        try {
          await cluster.close();
        } finally {
          await owned.close();
        }
      },
    };
  } catch (error) {
    try {
      await cluster.close();
    } finally {
      await files?.close();
    }
    throw error;
  }
}
