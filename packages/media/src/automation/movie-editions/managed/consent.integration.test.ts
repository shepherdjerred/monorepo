import { expect, test } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { testPlexBindingExecution } from "#testing/plex-binding-execution.ts";
import { MovieEditionKeySchema } from "#shared/movie-editions/registry.ts";
import { chooseTestMovieEdition } from "#infrastructure/movie-editions/test-support.ts";
import type { MediaActor } from "#application/auth.ts";
import { grantTestRequesterAccess } from "#testing/authority.ts";
import {
  movieUpgradeVideoHooks,
  openManagedMovieFixture,
  stagePromoteAndFinishMovieFixture,
  submitAndObserveMovieV4,
} from "#automation/movie-editions/test-support.ts";

const h = automationTestHarness();
const videoHooks = movieUpgradeVideoHooks({ bitrateKbps: 160_000 });

test.each(MovieEditionKeySchema.options)(
  "creating and cancelling a real personal %s request preserves an independent household transfer through Plex publication",
  async (edition) => {
    const { db, f, selected } = await openManagedMovieFixture(
      h,
      edition,
      videoHooks.trackDirectory,
      videoHooks.videos(),
    );
    const reserved = await f.movie.reconcileMovieIntentV4(
      f.input,
      testPlexBindingExecution(),
    );
    expect(reserved.status).toBe("acquire");
    if (reserved.attemptId === null)
      throw new Error("Household transfer missing");
    const input = {
      schemaVersion: 4 as const,
      operationId: f.input.operationId,
      attemptId: reserved.attemptId,
      scope: f.scope,
    };
    const before = await db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: input.attemptId },
    });
    const target = await db.mediaIntent.findUniqueOrThrow({
      where: { mediaId_edition: selected },
    });
    expect(target.libraryMonitoring).toBe(true);
    const user = await db.mediaUser.create({
      data: {
        plexAccountId: crypto.randomUUID(),
        displayName: "Independent movie requester",
      },
    });
    await grantTestRequesterAccess(db, user.id, "fixture-server");
    const actor: MediaActor = { ...user, role: "member" };
    const chosen = await chooseTestMovieEdition(db, {
      actor,
      mediaId: f.scope.mediaId,
      edition,
      access: { serverMachineId: "fixture-server", movieSectionId: "1" },
    });
    const requests = await chosen.app.listMovieEditionRequests(actor, {
      subjectUserId: actor.id,
      cursor: null,
    });
    const request = requests.items.find(
      (item) => item.requestId === chosen.result.requestId,
    );
    if (request === undefined) throw new Error("Real personal request missing");
    await chosen.app.cancelMovieEditionRequest(actor, crypto.randomUUID(), {
      schemaVersion: 3,
      action: "cancel_request",
      subjectUserId: actor.id,
      scope: request.scope,
      requestId: request.requestId,
      expected: {
        targetVersion: request.targetVersion,
        requestVersion: request.requestVersion,
        choiceRevision: request.choiceRevision,
      },
    });
    expect(
      await db.mediaIntent.findUniqueOrThrow({
        where: { mediaId_edition: selected },
      }),
    ).toMatchObject({
      generation: target.generation,
      libraryMonitoring: true,
      monitoring: true,
      desiredPresence: true,
    });
    await submitAndObserveMovieV4(f.movie, input);
    await stagePromoteAndFinishMovieFixture(f, input);
    expect(
      await db.acquisitionAttempt.findUniqueOrThrow({
        where: { id: input.attemptId },
        include: { reservations: true, torrent: true },
      }),
    ).toMatchObject({
      state: "completed",
      sponsorRequestId: null,
      identityEvidence: before.identityEvidence,
      movieEditionAuthority: before.movieEditionAuthority,
      reservations: [],
      torrent: { owned: true },
    });
    expect(
      await db.mediaRequest.count({ where: { ...selected, active: true } }),
    ).toBe(0);
    expect(await db.mediaRequest.count({ where: selected })).toBe(1);
    expect(f.wire.additions()).toBe(1);
  },
  60_000,
);
