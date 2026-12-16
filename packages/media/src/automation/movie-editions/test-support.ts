import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { afterEach, beforeAll, expect, vi } from "vitest";
import { z } from "zod";
import type { MediaActor } from "#application/auth.ts";
import type { PrismaClient } from "#generated/prisma/client.ts";
import type { PlexItem } from "#integrations/plex.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { observeMediaUpgradeCleanup } from "#automation/plex-binding/cleanup.ts";
import { matchRelease } from "#domain/release-parser.ts";
import { MovieLifecycleCommands } from "#infrastructure/movie-editions/lifecycle/commands.ts";
import type { QualityRulesSchema } from "#shared/api.ts";
import type { MovieAttemptOperationV4 } from "#shared/movie-editions/lifecycle/automation-v4.ts";
import type {
  MovieEditionKey,
  MovieEditionScope,
} from "#shared/movie-editions/registry.ts";
import type { automationTestHarness } from "#testing/automation.ts";
import { movieVideoFixture } from "#testing/movie-video.ts";
import { requestTestMovieV4 } from "#testing/movie-v4.ts";
import { createManagedMovieFixture } from "#testing/movie-workflow/managed-fixture.ts";
import { finishMovieFixturePublication } from "#testing/movie-workflow/upgrade-fixture.ts";
import { testPlexBindingExecution } from "#testing/plex-binding-execution.ts";
import { testPublicationExecution } from "#testing/publication-execution.ts";

export function sha256Hex(value: Uint8Array) {
  return createHash("sha256").update(value).digest("hex");
}

/** Shared vitest lifecycle hooks for a single movie video fixture with tracked closers and directories. */
export function movieVideoFixtureHooks(options?: {
  restoreMocks?: boolean;
  reverseClosers?: boolean;
}) {
  const closers: (() => Promise<void>)[] = [];
  const directories: string[] = [];
  let fixtureBytes: Uint8Array | undefined;
  beforeAll(async () => {
    fixtureBytes = await movieVideoFixture();
  });
  afterEach(async () => {
    if (options?.restoreMocks === true) vi.restoreAllMocks();
    const pending = closers.splice(0);
    if (options?.reverseClosers === true) pending.reverse();
    for (const close of pending) await close();
    for (const directory of directories.splice(0))
      await rm(directory, { recursive: true, force: true });
  });
  return {
    bytes: () => {
      if (fixtureBytes === undefined)
        throw new Error("Movie video fixture accessed before beforeAll");
      return fixtureBytes;
    },
    trackCloser: (close: () => Promise<void>) => {
      closers.push(close);
    },
    trackDirectory: (directory: string) => {
      directories.push(directory);
    },
  };
}

/** Shared vitest lifecycle hooks for original + 4K upgrade movie video fixtures. */
export function movieUpgradeVideoHooks(options?: { bitrateKbps?: number }) {
  const closers: (() => Promise<void>)[] = [];
  const directories: string[] = [];
  let originalBytes: Uint8Array | undefined;
  let upgradeBytes: Uint8Array | undefined;
  beforeAll(async () => {
    originalBytes = await movieVideoFixture();
    upgradeBytes =
      options?.bitrateKbps === undefined
        ? await movieVideoFixture(3840)
        : await movieVideoFixture(3840, undefined, {
            bitrateKbps: options.bitrateKbps,
          });
  });
  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
    for (const directory of directories.splice(0))
      await rm(directory, { recursive: true, force: true });
  });
  return {
    videos: () => {
      if (originalBytes === undefined || upgradeBytes === undefined)
        throw new Error(
          "Movie upgrade video fixtures accessed before beforeAll",
        );
      return { original: originalBytes, upgrade: upgradeBytes };
    },
    trackCloser: (close: () => Promise<void>) => {
      closers.push(close);
    },
    trackDirectory: (directory: string) => {
      directories.push(directory);
    },
  };
}

/** Cancels a user's movie edition request using current target/request versions. */
export async function cancelMovieRequestV4(
  db: PrismaClient,
  actor: MediaActor,
  scope: MovieEditionScope,
  options?: {
    commands?: Pick<MovieLifecycleCommands, "cancelMovieEditionRequest">;
    requestId?: string;
  },
) {
  const request =
    options?.requestId === undefined
      ? await db.mediaRequest.findUniqueOrThrow({
          where: {
            userId_mediaId_edition: {
              userId: actor.id,
              mediaId: scope.mediaId,
              edition: scope.edition,
            },
          },
        })
      : await db.mediaRequest.findUniqueOrThrow({
          where: { id: options.requestId },
        });
  const target = await db.mediaIntent.findUniqueOrThrow({
    where: {
      mediaId_edition: { mediaId: scope.mediaId, edition: scope.edition },
    },
  });
  const commands =
    options?.commands ??
    new MovieLifecycleCommands(db, {
      keepDays: 30,
      serverMachineId: "fixture-server",
      movieSectionId: "1",
    });
  await commands.cancelMovieEditionRequest(actor, crypto.randomUUID(), {
    schemaVersion: 3,
    action: "cancel_request",
    scope,
    subjectUserId: actor.id,
    requestId: request.id,
    expected: {
      targetVersion: target.version,
      requestVersion: request.version,
      choiceRevision: request.movieEditionChoiceRevision,
    },
  });
}

/** Loads a user by ID as a member actor and cancels their movie edition request. */
export async function cancelUserMovieRequestV4(
  db: PrismaClient,
  userId: string,
  scope: MovieEditionScope,
  options?: {
    commands?: Pick<MovieLifecycleCommands, "cancelMovieEditionRequest">;
    requestId?: string;
  },
) {
  const user = await db.mediaUser.findUniqueOrThrow({ where: { id: userId } });
  await cancelMovieRequestV4(db, { ...user, role: "member" }, scope, options);
}

/** Queues a retry command for a movie edition scope and returns its created operation row. */
export async function retryMovieEditionOperationV4(
  db: PrismaClient,
  actor: MediaActor,
  scope: MovieEditionScope,
  commands?: Pick<MovieLifecycleCommands, "retryMovieEditionV4">,
) {
  const media = await db.mediaItem.findUniqueOrThrow({
    where: { id: scope.mediaId },
  });
  const target = await db.mediaIntent.findUniqueOrThrow({
    where: {
      mediaId_edition: { mediaId: scope.mediaId, edition: scope.edition },
    },
  });
  const client =
    commands ??
    new MovieLifecycleCommands(db, {
      keepDays: 30,
      serverMachineId: "fixture-server",
      movieSectionId: "1",
    });
  const queued = await client.retryMovieEditionV4(actor, crypto.randomUUID(), {
    schemaVersion: 4,
    scope,
    expected: { mediaVersion: media.version, targetVersion: target.version },
    command: { action: "retry" },
  });
  return db.operation.findUniqueOrThrow({
    where: { id: z.uuid().parse(queued.result.operationId) },
  });
}

/** Asserts that an active Plex session on the old file blocks cleanup observation and purge. */
export async function assertActivePlaybackProtectsCleanup(f: {
  wire: {
    control: {
      sessions: PlexItem[];
    };
  };
  old: { path: string };
  context: MediaAutomationContext;
  cleanupInput: Parameters<typeof observeMediaUpgradeCleanup>[1];
  physical: {
    cleanupSupersededMediaFile: (
      input: Parameters<typeof observeMediaUpgradeCleanup>[1],
    ) => Promise<unknown>;
  };
}) {
  f.wire.control.sessions = [
    {
      ratingKey: "synthetic-active",
      type: "movie",
      title: "Synthetic active playback",
      Media: [{ Part: [{ id: 999_999, file: f.old.path }] }],
    },
  ];
  expect(
    await observeMediaUpgradeCleanup(
      f.context,
      f.cleanupInput,
      testPlexBindingExecution(),
    ),
  ).toEqual({ status: "protected", reason: "reconciliation_required" });
  expect(
    await f.physical.cleanupSupersededMediaFile(f.cleanupInput),
  ).toMatchObject({ status: "protected" });
}

/** Creates a managed movie fixture and asserts no personal requests exist for the edition. */
export async function openManagedMovieFixture(
  h: ReturnType<typeof automationTestHarness>,
  edition: MovieEditionKey,
  trackDirectory: (directory: string) => void,
  videos: { original: Uint8Array; upgrade: Uint8Array },
) {
  const db = h.database();
  const f = await createManagedMovieFixture(h, edition, trackDirectory, videos);
  const selected = { mediaId: f.scope.mediaId, edition };
  expect(await db.mediaRequest.count({ where: selected })).toBe(0);
  return { db, f, selected };
}

/** Submits and observes a movie acquisition through ready state. */
export async function submitAndObserveMovieV4(
  movie: {
    submitMovieTorrentV4: (
      input: MovieAttemptOperationV4,
      execution: ReturnType<typeof testPlexBindingExecution>,
    ) => Promise<unknown>;
    observeMovieAcquisitionV4: (
      input: MovieAttemptOperationV4,
      execution: ReturnType<typeof testPlexBindingExecution>,
    ) => Promise<unknown>;
  },
  input: MovieAttemptOperationV4,
) {
  expect(
    await movie.submitMovieTorrentV4(input, testPlexBindingExecution()),
  ).toEqual({ status: "submitted", reason: null });
  expect(
    await movie.observeMovieAcquisitionV4(input, testPlexBindingExecution()),
  ).toEqual({ status: "ready", reason: null });
}

/** Stages, promotes, and completes publication for a movie fixture attempt. */
export async function stagePromoteAndFinishMovieFixture(
  f: Parameters<typeof finishMovieFixturePublication>[0] & {
    fileMovie: {
      inspectAndStageMovieV4: (
        input: MovieAttemptOperationV4,
        execution: ReturnType<typeof testPublicationExecution>,
      ) => Promise<unknown>;
      promoteMovieFilesV4: (
        input: MovieAttemptOperationV4,
        execution: ReturnType<typeof testPublicationExecution>,
      ) => Promise<unknown>;
    };
  },
  input: MovieAttemptOperationV4,
) {
  expect(
    await f.fileMovie.inspectAndStageMovieV4(input, testPublicationExecution()),
  ).toEqual({ status: "staged" });
  expect(
    await f.fileMovie.promoteMovieFilesV4(input, testPublicationExecution()),
  ).toEqual({ status: "published" });
  await finishMovieFixturePublication(f, input);
}

/** Promotes files, publishes to Plex, and finalizes a movie acquisition attempt. */
export async function promotePublishAndFinalizeMovieV4(
  fileMovie: {
    promoteMovieFilesV4: (
      input: MovieAttemptOperationV4,
      execution: ReturnType<typeof testPublicationExecution>,
    ) => Promise<unknown>;
  },
  movie: {
    publishMovieToPlexV4: (
      input: MovieAttemptOperationV4,
      execution: ReturnType<typeof testPlexBindingExecution>,
    ) => Promise<unknown>;
    finalizeMovieAcquisitionV4: (
      input: MovieAttemptOperationV4,
      execution: ReturnType<typeof testPlexBindingExecution>,
    ) => Promise<unknown>;
  },
  input: MovieAttemptOperationV4,
) {
  expect(
    await fileMovie.promoteMovieFilesV4(input, testPublicationExecution()),
  ).toEqual({ status: "published" });
  expect(
    await movie.publishMovieToPlexV4(input, testPlexBindingExecution()),
  ).toEqual({ status: "available", reason: null });
  await movie.finalizeMovieAcquisitionV4(input, testPlexBindingExecution());
}

/** Asserts that a managed movie has zero personal requests/choices and exactly one attempt. */
export async function assertManagedAcquisitionCounts(
  db: PrismaClient,
  mediaId: string,
  edition?: MovieEditionKey,
) {
  expect(
    await db.mediaRequest.count({
      where: edition === undefined ? { mediaId } : { mediaId, edition },
    }),
  ).toBe(0);
  expect(
    await db.movieEditionChoice.count({ where: { rootMediaId: mediaId } }),
  ).toBe(0);
  expect(
    await db.acquisitionAttempt.count({
      where: { mediaIds: { has: mediaId } },
    }),
  ).toBe(1);
}

/** Bumps a quality profile to version 1 with the provided rules. */
export async function bumpQualityProfileVersion(
  db: PrismaClient,
  profileId: string,
  rules: z.infer<typeof QualityRulesSchema>,
) {
  await db.qualityProfileVersion.create({
    data: { profileId, version: 1, rules },
  });
  await db.qualityProfile.update({
    where: { id: profileId },
    data: { version: 1, rules },
  });
}

/** Sets up the base harness fixture with default movie quality profile and a v4 movie request. */
export async function setupDefaultMovieRequestFixture(
  h: ReturnType<typeof automationTestHarness>,
  edition: MovieEditionKey,
) {
  const f = await h.fixture();
  const db = h.database();
  await db.qualityProfileDefault.upsert({
    where: { kind: "movie" },
    create: { kind: "movie", profileId: f.profile.id },
    update: { profileId: f.profile.id },
  });
  const requested = await requestTestMovieV4(db, f.user, f.media.id, edition);
  return { f, db, requested };
}

/** Matches a release against a newly created unrelated movie item and asserts a mismatch. */
export async function matchReleaseAgainstWrongMovie(
  db: PrismaClient,
  source: { providerId: string; title: string; sizeBytes: number },
) {
  const wrong = await db.mediaItem.create({
    data: { kind: "movie", title: "Another movie", year: 2018 },
  });
  const attributes = matchRelease({
    id: crypto.randomUUID(),
    providerId: source.providerId,
    title: source.title,
    sizeBytes: source.sizeBytes,
    media: {
      id: wrong.id,
      kind: "movie",
      title: wrong.title,
      year: wrong.year,
    },
    knownEpisodes: [],
  }).attributes;
  expect(attributes.identityConfidence).toBe("mismatch");
  return { wrong, attributes };
}
