import { expect, test } from "vitest";
import { z } from "zod";
import { createAcquisitionActivities } from "#automation/acquisition.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { movieManagementContext } from "#automation/movie-editions/management-context.ts";
import {
  PERSONAL_MOVIE_DUE_CURSOR,
  sweepPersonalMovieDueV4,
} from "#automation/reconciliation/personal-movie-due.ts";
import { createOutboxActivities } from "#automation/store.ts";
import { compileQualityGuide } from "#domain/quality-guide/compile.ts";
import guides from "#domain/quality-guide/guide-fixture.json";
import type { Database } from "#infrastructure/database.ts";
import { reconcileRetiredQualityProfiles } from "#infrastructure/quality-profiles/reconcile.ts";
import { retireQualityProfile } from "#infrastructure/quality-profiles/retire.ts";
import { MovieOperationV4Schema } from "#shared/movie-editions/lifecycle/automation-v4.ts";
import type { QualityGuideKind } from "#shared/quality-guide/contract.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { createFixtureLifecycle } from "#testing/fixture-lifecycle.ts";
import { movieVideoFixture } from "#testing/movie-video.ts";
import { createMovieWorkflowFixture } from "#testing/movie-workflow/fixture.ts";
import {
  acquireMovieFixture,
  finishMovieFixturePublication,
  publishMovieFixtureFiles,
} from "#testing/movie-workflow/upgrade-fixture.ts";
import { testPlexBindingExecution } from "#testing/plex-binding-execution.ts";
import { createManagedSeriesFixture } from "#testing/series-workflow/fixture.ts";

async function retire(db: Database, profileId: string, kind: QualityGuideKind) {
  const actor = await db.mediaUser.create({
    data: {
      role: "owner",
      displayName: "Profile owner",
      plexAccountId: crypto.randomUUID(),
    },
  });
  const { rules, name } = compileQualityGuide(kind, {
    revision: guides.revision,
    committedAt: guides.committedAt,
    ...guides.sources[kind],
  });
  const replacement = await db.qualityProfile.create({
    data: {
      name,
      version: 1,
      rules,
      versions: { create: { version: 1, rules } },
    },
  });
  await db.qualityProfileDefault.upsert({
    where: { kind },
    create: { kind, profileId: replacement.id },
    update: { profileId: replacement.id },
  });
  await db.$transaction((tx) =>
    retireQualityProfile(tx, actor, profileId, {
      expectedVersion: 0,
      kind,
      replacementId: replacement.id,
    }),
  );
  return replacement.id;
}

async function finishAutomaticWait(
  context: MediaAutomationContext,
  operationId: string,
  result: { status: string; attemptId: string | null; reason: string | null },
) {
  expect(result).toMatchObject({ status: "waiting", attemptId: null });
  const { db, startWorkflow } = context;
  await createOutboxActivities(db, startWorkflow).finishMediaOperation({
    operationId,
    // Both acquisition workflows complete a wait and let due sweeps recheck.
    status: "completed",
    reason: result.reason,
  });
  expect(
    await db.applicationEvent.count({
      where: { kind: { in: ["acquisition_failed", "system_intervention"] } },
    }),
  ).toBe(0);
}

async function expectProfileAfterSync(
  db: Database,
  input: { mediaId: string; generation: number },
  profileId: string,
  migrated: boolean,
) {
  await reconcileRetiredQualityProfiles(db);
  const target = await db.mediaIntent.findUniqueOrThrow({
    where: { mediaId_edition: { mediaId: input.mediaId, edition: "default" } },
  });
  expect(target).toMatchObject({
    profileId,
    generation: input.generation + (migrated ? 1 : 0),
    monitoring: true,
    desiredPresence: true,
  });
}

test("a new movie reservation waits for the next guide sync after retirement", async () => {
  const f = await createMovieWorkflowFixture("default");
  try {
    const { db, profile, context } = f.source;
    const replacement = await retire(db, profile.id, "movie");
    const sweep = () =>
      sweepPersonalMovieDueV4(
        movieManagementContext(context),
        PERSONAL_MOVIE_DUE_CURSOR + "start",
      );
    await sweep();
    const due = { idempotencyKey: { startsWith: "personal-movie-due-v4:" } };
    const operation = await db.operation.findFirstOrThrow({ where: due });
    const input = z
      .object(MovieOperationV4Schema.shape)
      .parse(operation.payload);
    await finishAutomaticWait(
      context,
      input.operationId,
      await f.movie.reconcileMovieIntentV4(input, testPlexBindingExecution()),
    );
    expect(await f.evidence()).toMatchObject({ attempts: [], adds: 0 });
    await expectProfileAfterSync(db, f.input, replacement, true);
    await sweep();
    expect(
      await db.operation.count({
        where: {
          ...due,
          payload: { path: ["generation"], equals: input.generation + 1 },
        },
      }),
    ).toBe(1);
  } finally {
    await f.close();
  }
});

const h = automationTestHarness();

test("a selected episode cannot pin a retired TV profile before guide sync", async () => {
  const f = await h.fixture("123", { kind: "episode" });
  const db = h.database();
  const replacement = await retire(db, f.profile.id, "series");
  const context = h.context();
  await finishAutomaticWait(
    context,
    f.input.operationId,
    await createAcquisitionActivities(context).reconcileMediaIntent(f.input),
  );
  expect(await db.acquisitionReservation.count()).toBe(0);
  await expectProfileAfterSync(db, f.input, replacement, true);
});

test("an admitted TV upgrade drains before its retired profile migrates", async () => {
  const { db, directories, close } = await createFixtureLifecycle();
  try {
    const f = await createManagedSeriesFixture(
      db,
      (directory) => directories.push(directory),
      {
        original: await movieVideoFixture(1280),
        upgrade: await movieVideoFixture(1920, undefined, {
          bitrateKbps: 160_000,
        }),
        beforeSweep: async ({ handoff }) => {
          // The file harness also creates a movie. Only TV can use this profile.
          await db.mediaIntent.update({
            where: {
              mediaId_edition: {
                mediaId: handoff.media.id,
                edition: "default",
              },
            },
            data: { profileId: null, monitoring: false },
          });
        },
      },
    );
    const command = await f.reserve();
    const replacement = await retire(db, f.profile.id, "series");
    await expectProfileAfterSync(db, f.input, f.profile.id, false);
    expect(await f.acquired.submitMediaTorrent(command)).toMatchObject({
      status: "submitted",
    });
    expect(await f.acquired.observeMediaAcquisition(command)).toMatchObject({
      status: "ready",
    });
    expect(await f.physical.inspectAndStageMedia(command)).toEqual({
      status: "staged",
    });
    expect(await f.physical.promoteMediaFiles(command)).toEqual({
      status: "published",
    });
    expect(await f.publication.publishMediaToPlex(command)).toMatchObject({
      status: "available",
    });
    await f.publication.finalizeMediaAcquisition(command);
    expect(f.wire.additions()).toBe(1);
    await expectProfileAfterSync(db, f.input, replacement, true);
  } finally {
    await close();
  }
});

test("a transfer under a retired profile publishes to Plex before reassignment", async () => {
  const f = await createMovieWorkflowFixture("default");
  try {
    const { db, profile } = f.source;
    const input = await acquireMovieFixture(f);
    const replacement = await retire(db, profile.id, "movie");
    await expectProfileAfterSync(db, f.input, profile.id, false);
    await publishMovieFixtureFiles(f, input);
    await finishMovieFixturePublication(f, input);
    expect(await f.evidence()).toMatchObject({
      attempts: [{ state: "completed", reservations: [] }],
      assets: [{ state: "published" }],
      adds: 1,
    });
    await expectProfileAfterSync(db, f.input, replacement, true);
  } finally {
    await f.close();
  }
});
