import { expect } from "vitest";
import { z } from "zod";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import type { Database } from "#infrastructure/database.ts";
import type { CredentialCipher } from "#application/security.ts";
import type { MediaActor } from "#application/auth.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { nativeArchiveFixture } from "#automation/native-archive/test-fixture.ts";
import { mappedPublicationFixture } from "#automation/publication-proof/test-fixture.ts";
import { PrismaRecovery } from "#infrastructure/recovery/service.ts";
import {
  QualityRulesSchema,
  PublicReleaseAttributesSchema,
} from "#shared/api.ts";
import { createMediaFileActivities } from "#automation/files/activities.ts";
import { createPublicationActivities } from "#automation/publication.ts";
import { FilePlanSchema } from "#automation/files/types.ts";
import { queueNativeArchiveCleanup } from "./continuation.ts";
import { CleanupNativeArchiveInputSchema } from "#shared/native-recovery/archive.ts";
import { createNativeArchiveFileActivities } from "#automation/native-archive/activities.ts";
import {
  archiveReviewObserver,
  observeArchiveCleanup,
} from "#automation/native-archive/fixtures/observe.ts";
import { prepareNativeArchiveFiles } from "#automation/native-archive/files.ts";
import { finishArchivePreparation } from "#automation/native-archive/plan.ts";
import { nativePlexWireFixture } from "#migration/native-plex/test-fixture.ts";
import { readPlexCanonicalTargets } from "#infrastructure/plex-binding/canonical.ts";
import { chooseCurrentTestMovieEdition } from "#infrastructure/movie-editions/test-support.ts";

export type ArchiveDiagnosticStage =
  | "fixture.archive-base"
  | "fixture.initial-review"
  | "fixture.initial-apply"
  | "fixture.household"
  | "fixture.old-cleanup-queue"
  | "fixture.old-cleanup-network"
  | "fixture.old-cleanup-files"
  | "fixture.snapshots"
  | "fixture.successor-choice"
  | "fixture.successor-acquisition"
  | "fixture.successor-stage"
  | "fixture.successor-promote"
  | "fixture.successor-publication"
  | "fixture.successor-finalize"
  | "fixture.ready"
  | "review.command"
  | "review.network"
  | "review.files"
  | "apply.command"
  | "apply.network"
  | "apply.files"
  | "apply.ack"
  | "cleanup.queue"
  | "cleanup.network"
  | "cleanup.files"
  | "cleanup.ack"
  | "assertions";

/** Real household declarations; the only injected authority is the fixture's scoped Plex identity mapping. */
export async function releaseTransitionHousehold(
  db: Database,
  f: {
    prior: { actor: MediaActor };
    file: { user: MediaActor; media: { id: string } };
  },
  options: {
    serverMachineId?: string;
    intent?: "request" | "no_longer_request";
    assertNativeReceipts?: number;
  } = {},
) {
  const serverMachineId = options.serverMachineId ?? "server";
  const intent = options.intent ?? "request";
  for (const user of await db.mediaUser.findMany()) {
    const relevant = [f.prior.actor.id, f.file.user.id].includes(user.id);
    const mapping = {
      serverMachineId,
      kind: "account",
      homeUserId: null,
      permittedSectionIds: relevant ? ["1"] : ["2"],
      permittedMediaKinds: relevant ? ["movie"] : ["series"],
      plexRestricted: false,
      verifiedAt: new Date(),
    };
    await db.plexIdentityMapping.upsert({
      where: { userId: user.id },
      create: { userId: user.id, ...mapping },
      update: { ...mapping, version: { increment: 1 } },
    });
  }
  const service = new PrismaRecovery(db, serverMachineId);
  const prepared = await service.prepare(f.prior.actor, crypto.randomUUID(), {
    mediaIds: [f.file.media.id],
  });
  const id = z.uuid().parse(prepared.recoveryReviewId);
  const detail = await service.detail(f.prior.actor, id);
  expect(detail.scope.blockers).toEqual([]);
  if (options.assertNativeReceipts !== undefined)
    expect(detail.scope.nativeReceipts).toHaveLength(
      options.assertNativeReceipts,
    );
  for (const actor of [f.prior.actor, f.file.user])
    await service.respond(actor, crypto.randomUUID(), id, {
      scopeHash: detail.scopeHash,
      declarations: [{ mediaId: f.file.media.id, intent }],
      acknowledgePending: true,
    });
  const reviewed = await service.detail(f.prior.actor, id);
  await service.release(f.prior.actor, crypto.randomUUID(), id, {
    expectedVersion: reviewed.version,
    scopeHash: reviewed.scopeHash,
    responseHash: z.string().parse(reviewed.responseHash),
    confirmHouseholdBaseline: true,
    confirmExistingPins: true,
    acknowledgeMissingHistory: true,
  });
}

export async function setupObservedArchiveCleanup(
  db: Database,
  cipher: CredentialCipher,
) {
  const fixture = await nativeArchiveFixture(db, cipher, {
    chain: 2,
    publicationAgeDays: 8,
  });
  await fixture.prepare();
  const receiptId = await fixture.apply();
  await db.recoveryHold.updateMany({
    where: { mediaId: fixture.file.media.id, edition: "default" },
    data: { releasedAt: new Date(), releasedById: fixture.prior.actor.id },
  });
  await db.mediaIntent.updateMany({
    where: { mediaId: fixture.file.media.id, edition: "default" },
    data: {
      automationEpoch: fixture.runtime.recoveryEpoch,
      desiredPresence: true,
    },
  });
  const row = await db.nativeArchiveCleanupContinuation.findFirstOrThrow({
    where: { receiptId },
  });
  const operationId = await db.$transaction((tx) =>
    queueNativeArchiveCleanup(tx, {
      continuationId: row.id,
      expectedVersion: row.version,
    }),
  );
  const operation = await db.operation.findUniqueOrThrow({
    where: { id: z.uuid().parse(operationId) },
  });
  const activity = CleanupNativeArchiveInputSchema.parse(operation.payload);
  await observeArchiveCleanup(fixture.observerContext, activity);
  return { fixture, activity };
}

export async function shortenStorageAuthorityOnce(
  db: Database,
  storage: { rootPath: string; expiresAt: Date },
  recoveryEpoch: number,
  state: { shortened: boolean },
) {
  if (state.shortened)
    throw new Error("Storage deadline may only be shortened once");
  const expiresAt = new Date(Date.now() + 2000);
  expect(expiresAt.getTime()).toBeLessThan(storage.expiresAt.getTime());
  const changed = await db.mediaStorageAuthority.updateMany({
    where: {
      rootPath: storage.rootPath,
      recoveryEpoch,
      revokedAt: null,
      expiresAt: storage.expiresAt,
    },
    data: { expiresAt },
  });
  expect(changed.count).toBe(1);
  state.shortened = true;
}

export async function bumpProfileTagCutoff(
  db: Database,
  profileId: string,
  tag: string,
) {
  const profile = await db.qualityProfile.findUniqueOrThrow({
    where: { id: profileId },
  });
  await db.qualityProfile.update({
    where: { id: profile.id },
    data: {
      version: { increment: 1 },
      rules: z.record(z.string(), z.json()).parse({
        ...QualityRulesSchema.parse(profile.rules),
        tagScores: { [tag]: 10 },
        cutoffScore: 10,
      }),
    },
  });
}

export async function observeAndFinishArchivePlan(
  db: Database,
  f: Awaited<ReturnType<typeof nativeArchiveFixture>>,
  command: {
    nativeRecoveryId?: string | null | undefined;
    operationId?: string | null | undefined;
  },
) {
  const planId = z.uuid().parse(command.nativeRecoveryId);
  const prepareInput = {
    planId,
    operationId: z.uuid().parse(command.operationId),
  };
  const observe = archiveReviewObserver(f.observerContext);
  await observe(prepareInput);
  await finishArchivePreparation(
    f.context,
    prepareInput,
    await prepareNativeArchiveFiles(f.context, prepareInput),
  );
  const plan = await db.nativeRecoveryPlan.findUniqueOrThrow({
    where: { id: planId },
  });
  return { planId, observe, plan };
}

/** A/B/C and its original approval are produced before D; no historical file path or receipt is rewritten. */
export async function archivePublicationTransitionFixture(
  db: Database,
  cipher: CredentialCipher,
  network: MediaAutomationContext,
  options: {
    stopOldCleanup?: "allocated" | "prepared" | "complete";
    traceStage?: (stage: ArchiveDiagnosticStage) => void;
  } = {},
) {
  const traceStage =
    options.traceStage ??
    (() => {
      // Stage diagnostics are optional for unrelated fixture consumers.
    });
  traceStage("fixture.archive-base");
  const f = await nativeArchiveFixture(db, cipher, {
    chain: 3,
    selected: "first",
    publicationAgeDays: 8,
    fileFactory: () => mappedPublicationFixture(db),
  });
  try {
    traceStage("fixture.initial-review");
    await f.prepare();
    traceStage("fixture.initial-apply");
    const receiptId = await f.apply();
    traceStage("fixture.household");
    await releaseTransitionHousehold(db, f);
    traceStage("fixture.old-cleanup-queue");
    const old = await db.nativeArchiveCleanupContinuation.findFirstOrThrow({
      where: { receiptId, originalCleanupId: f.first.id },
    });
    const coordinatorOperationId = z.uuid().parse(
      await db.$transaction((tx) =>
        queueNativeArchiveCleanup(tx, {
          continuationId: old.id,
          expectedVersion: old.version,
        }),
      ),
    );
    if (options.stopOldCleanup !== undefined) {
      const operation = await db.operation.findUniqueOrThrow({
        where: { id: coordinatorOperationId },
      });
      const cleanup = CleanupNativeArchiveInputSchema.parse(operation.payload);
      traceStage("fixture.old-cleanup-network");
      await observeArchiveCleanup(f.observerContext, cleanup);
      const checkpoint = f.context.files.checkpoint;
      const interrupted = new Error(
        `Actual old cleanup stopped at ${options.stopOldCleanup}`,
      );
      const stop =
        options.stopOldCleanup === "allocated"
          ? "native-archive-execution-committed"
          : options.stopOldCleanup === "prepared"
            ? "purged"
            : "native-archive-before-commit";
      f.context.files.checkpoint = async (phase) => {
        await checkpoint(phase);
        if (phase === stop) throw interrupted;
      };
      try {
        traceStage("fixture.old-cleanup-files");
        await expect(
          createNativeArchiveFileActivities(
            f.context,
            f.execution,
          ).cleanupNativeArchiveFiles(cleanup),
        ).rejects.toBe(interrupted);
      } finally {
        f.context.files.checkpoint = checkpoint;
      }
    }
    traceStage("fixture.snapshots");
    const oldContinuation =
      await db.nativeArchiveCleanupContinuation.findUniqueOrThrow({
        where: { id: old.id },
      });
    if (options.stopOldCleanup === undefined)
      expect(oldContinuation.executionEvidence).toBeNull();
    else expect(oldContinuation.executionEvidence).not.toBeNull();
    const oldReceipt = await db.nativeRecoveryReceipt.findUniqueOrThrow({
      where: { id: receiptId },
    });
    const oldCleanups = await db.upgradeCleanup.findMany({
      where: { id: { in: f.cleanups.map((row) => row.id) } },
      orderBy: { id: "asc" },
    });
    await bumpProfileTagCutoff(db, f.file.profile.id, "preferred");
    f.file.context.serverMachineId = "server";
    traceStage("fixture.successor-choice");
    await chooseCurrentTestMovieEdition(db, {
      requestId: f.file.request.id,
      access: { serverMachineId: "server", movieSectionId: "1" },
    });
    traceStage("fixture.successor-acquisition");
    const acquired = await f.file.acquisition(
      "Actual adjacent serving version D",
    );
    const release = await db.releaseCandidate.findUniqueOrThrow({
      where: { id: acquired.attempt.releaseId },
    });
    await db.releaseCandidate.update({
      where: { id: release.id },
      data: {
        attributes: z.record(z.string(), z.json()).parse({
          ...PublicReleaseAttributesSchema.parse(release.attributes),
          quality: "Remux-2160p",
          scoreTags: ["preferred"],
        }),
      },
    });
    const activities = createMediaFileActivities(f.file.context);
    traceStage("fixture.successor-stage");
    expect(await activities.inspectAndStageMedia(acquired.input)).toEqual({
      status: "staged",
    });
    traceStage("fixture.successor-promote");
    expect(await activities.promoteMediaFiles(acquired.input)).toEqual({
      status: "published",
    });
    const attempt = await db.acquisitionAttempt.findUniqueOrThrow({
      where: { id: acquired.attempt.id },
    });
    const entry = FilePlanSchema.parse(attempt.filePlan)[0];
    if (entry === undefined)
      throw new Error("Actual D publication plan missing");
    const access = await f.observerContext.plexAccess("movie");
    const serving = await db.libraryAsset.findUniqueOrThrow({
      where: { id: entry.assetId },
    });
    const wire = nativePlexWireFixture({
      access: [access],
      groups: [
        {
          canonicalPath: serving.path,
          sizeBytes: serving.sizeBytes.toString(),
          targets: await readPlexCanonicalTargets(
            db,
            entry.mediaIds.map((mediaId) => ({ mediaId, edition: "default" })),
          ),
        },
      ],
    });
    f.observerContext.plex = wire.create((url) => {
      if (url.pathname.endsWith("/refresh")) {
        expect(url.pathname).toBe(
          `/library/sections/${access.sectionId}/refresh`,
        );
        return new Response(null, { status: 200 });
      }
      return;
    });
    const publication = createPublicationActivities({
      ...network,
      serverMachineId: access.serverMachineId,
      plexAccess: f.observerContext.plexAccess,
      permittedSections: f.observerContext.permittedSections,
      plex: f.observerContext.plex,
    });
    traceStage("fixture.successor-publication");
    expect(await publication.publishMediaToPlex(acquired.input)).toEqual({
      status: "available",
      reason: null,
    });
    traceStage("fixture.successor-finalize");
    await publication.finalizeMediaAcquisition(acquired.input);
    const sources = await f.observerContext.qbittorrent.listAll();
    const source = {
      ...f.observation,
      hash: createHash("sha1").update(attempt.id).digest("hex"),
      infohash_v1: createHash("sha1").update(attempt.id).digest("hex"),
      infohash_v2: "",
      save_path: `/downloads/media/${attempt.id}`,
      content_path: `/downloads/media/${attempt.id}/video.mkv`,
      size: Buffer.byteLength(acquired.content),
    };
    await db.torrent.update({
      where: { id: z.uuid().parse(attempt.torrentId) },
      data: {
        state: "seeding",
        infoHash: source.infohash_v1,
        qbittorrentId: source.hash,
        observation: { torrent: source },
      },
    });
    f.observerContext.qbittorrent.listAll = () =>
      Promise.resolve([...sources, source]);
    f.observerContext.describeWorkflow = (workflowId) => {
      expect(workflowId).toBe(`media-operation-${coordinatorOperationId}`);
      return Promise.resolve({
        status: "FAILED",
        runId: `closed-${coordinatorOperationId}`,
      });
    };
    traceStage("fixture.ready");
    return {
      ...f,
      acquired,
      entry,
      oldContinuation,
      oldReceipt,
      oldCleanups,
      traceStage,
    };
  } catch (error) {
    await rm(f.file.directory, { recursive: true, force: true });
    throw error;
  }
}
