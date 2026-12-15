import { rm } from "node:fs/promises";
import { afterEach, expect, test } from "vitest";
import { z } from "zod";
import { automationTestHarness } from "#testing/automation.ts";
import { movieVideoFixture } from "#testing/movie-video.ts";
import { createManagedSeriesFixture } from "#testing/series-workflow/fixture.ts";
import { lockAcquisitionMedia } from "#infrastructure/acquisition-identity/locks.ts";
import { loadProfile } from "#automation/acquisition-candidates.ts";
import { preparePublicationProof } from "#automation/files/content-proof.ts";
import { recoverObsoletePublication } from "#automation/files/recovery.ts";
import { FilePlanSchema } from "#automation/files/types.ts";
import { readProviderCandidateAdmission } from "#automation/provider-selection.ts";

const h = automationTestHarness();
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

test("a managed season retained after compensation blocks the full season and settles only its unsubmitted duplicate", async () => {
  const db = h.database();
  const f = await createManagedSeriesFixture(
    db,
    (directory) => directories.push(directory),
    {
      original: await movieVideoFixture(1280),
      upgrade: await movieVideoFixture(1920, undefined, {
        bitrateKbps: 160_000,
      }),
    },
  );
  const command = await f.reserve();
  await expect(f.acquired.submitMediaTorrent(command)).resolves.toMatchObject({
    status: "submitted",
  });
  expect(f.wire.additions()).toBe(1);
  await expect(
    f.acquired.observeMediaAcquisition(command),
  ).resolves.toMatchObject({
    status: "ready",
  });
  await expect(f.physical.inspectAndStageMedia(command)).resolves.toEqual({
    status: "staged",
  });
  const where = { id: command.attemptId };
  const attempt = await db.acquisitionAttempt.findUniqueOrThrow({
    where,
    include: { reservations: true },
  });
  expect(attempt.identityEvidence).toMatchObject({ schemaVersion: 4 });
  const plan = FilePlanSchema.parse(attempt.filePlan);
  const context = await preparePublicationProof(f.files, plan);
  await db.$transaction(async (tx) => {
    await lockAcquisitionMedia(tx, attempt.mediaIds);
    await recoverObsoletePublication({
      context,
      tx,
      attemptId: command.attemptId,
      plan,
    });
  });
  const prior = await db.acquisitionAttempt.findUniqueOrThrow({ where });
  expect(prior).toMatchObject({
    state: "obsolete",
    failure: { reason: "publication_compensated" },
  });
  const mediaId = f.input.mediaId;
  const profile = await loadProfile(db, mediaId);
  if (profile === null) throw new Error("Managed episode lost its profile");
  const input = { releaseId: attempt.releaseId, mediaId, profile, rank: 0 };
  const reason = "compensated_season_source_retained";
  expect(await readProviderCandidateAdmission(f.context, input)).toMatchObject({
    accepted: false,
    reason,
  });
  expect(
    await readProviderCandidateAdmission(f.context, {
      ...input,
      mediaIds: [mediaId],
    }),
  ).toMatchObject({ accepted: true });

  // Model an unsubmitted reservation from before the admission guard was introduced.
  const operation = await db.operation.create({
    data: {
      kind: "reconcile_media",
      status: "running",
      targetId: mediaId,
      payload: {},
    },
  });
  const duplicate = await db.acquisitionAttempt.create({
    data: {
      releaseId: attempt.releaseId,
      mediaIds: attempt.mediaIds,
      generations: z.record(z.string(), z.int()).parse(attempt.generations),
      identityEvidence: z
        .record(z.string(), z.json())
        .parse(attempt.identityEvidence),
      failure: { profileId: profile.id, profileVersion: profile.version },
      state: "reserved",
      operationId: operation.id,
      coordinatorOperationId: operation.id,
      recoveryEpoch: attempt.recoveryEpoch,
      reservations: {
        create: attempt.reservations.map((reservation) => ({
          mediaId: reservation.mediaId,
          generation: reservation.generation,
        })),
      },
    },
  });
  expect(
    await f.acquired.submitMediaTorrent({
      attemptId: duplicate.id,
      operationId: operation.id,
    }),
  ).toEqual({ status: "obsolete", reason });
  expect(
    await db.acquisitionReservation.count({
      where: { attemptId: duplicate.id },
    }),
  ).toBe(0);
  expect(await db.acquisitionAttempt.findUniqueOrThrow({ where })).toEqual(
    prior,
  );
  expect(f.wire.additions()).toBe(1);

  // Once the catalog grows, the old transfer no longer covers the whole season.
  await db.mediaItem.create({
    data: {
      kind: "episode",
      parentId: f.series.id,
      title: "Third episode",
      seasonNumber: 1,
      episodeNumber: 3,
    },
  });
  expect(await readProviderCandidateAdmission(f.context, input)).toMatchObject({
    accepted: true,
  });
});
