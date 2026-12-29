import { z } from "zod";
import { FileOperations } from "#filesystem/operations.ts";
import type { PreparedImport } from "#filesystem/operations/staging.ts";
import { Prisma, type AcquisitionAttempt } from "#generated/prisma/client.ts";
import type { FileOperationManifest } from "#filesystem/operations-types.ts";
import { lockAcquisitionMedia } from "#infrastructure/acquisition-identity/locks.ts";
import { assertAcquisition } from "#automation/files/guards.ts";
import { importDescriptor } from "#automation/files/paths/import-descriptor.ts";
import { assertPlanEdition } from "./acquisition.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { ORDINARY_STAGING_BATCH_SIZE } from "#shared/acquisition/ordinary-staging.ts";
import {
  FileGuardError,
  GenerationsSchema,
  FilePlanSchema,
  type FilePlanEntry,
  type Transaction,
} from "#automation/files/types.ts";
import {
  publicationActiveGuard,
  assertPublicationActive,
  type PublicationContext,
} from "#automation/publication-proof/invocation.ts";

/** The explicit pack protocol settles its real batch in the existing effect transaction. */
export type SeriesPackStagingSettlementV1 = {
  assertCurrent: (
    tx: Transaction,
    attempt: AcquisitionAttempt,
  ) => Promise<void>;
  settle: (
    tx: Transaction,
    staged: readonly {
      entry: FilePlanEntry;
      manifest: FileOperationManifest;
    }[],
  ) => Promise<void>;
};

const PlanProfilePropertiesSchema = z.object({
  profileVersions: z.record(z.string(), z.number().int()),
});

export type PlanProfileReader = {
  mediaIntent: {
    findMany: (args: {
      where: { edition: "default"; mediaId: { in: string[] } };
    }) => Promise<
      readonly {
        mediaId: string;
        profileId: string | null;
        generation: number;
      }[]
    >;
  };
  $queryRaw: (query: Prisma.Sql) => Promise<unknown>;
  qualityProfile: {
    findMany: (args: {
      where: { id: { in: string[] } };
    }) => Promise<readonly { id: string; version: number }[]>;
  };
};

function assertEntryProfiles(
  entry: {
    mediaIds: readonly string[];
    profileVersions: Readonly<Record<string, number>>;
  },
  intents: ReadonlyMap<
    string,
    { profileId: string | null; generation: number }
  >,
  profiles: ReadonlyMap<string, { version: number }>,
  generations: Readonly<Record<string, number>>,
): void {
  for (const mediaId of entry.mediaIds) {
    const intent = intents.get(mediaId);
    if (intent === undefined)
      throw new Error(`Expected default media intent is missing: ${mediaId}`);
    if (intent.profileId === null) throw new FileGuardError("profile_missing");
    const profile = profiles.get(intent.profileId);
    if (profile === undefined)
      throw new Error(`Quality profile is missing: ${intent.profileId}`);
    if (
      profile.version !== entry.profileVersions[mediaId] ||
      intent.generation !== generations[mediaId]
    )
      throw new FileGuardError("profile_obsolete");
  }
}

/**
 * Verifies every entry's default profile version and generation in 3 batched
 * queries (intent lookup -> sorted shared profile lock -> current profile read)
 * instead of 3 queries per covered episode.
 */
export async function assertPlanProfiles(
  tx: PlanProfileReader,
  plan: readonly FilePlanEntry[],
  generations: Readonly<Record<string, number>>,
): Promise<void> {
  const parsed = plan.map((entry) => ({
    mediaIds: entry.mediaIds,
    profileVersions: PlanProfilePropertiesSchema.parse(entry.properties)
      .profileVersions,
  }));
  const mediaIds = [...new Set(parsed.flatMap((entry) => entry.mediaIds))];
  if (mediaIds.length === 0) return;
  const intents = await tx.mediaIntent.findMany({
    where: { edition: "default", mediaId: { in: mediaIds } },
  });
  const intentByMediaId = new Map(
    intents.map((intent) => [intent.mediaId, intent]),
  );
  const profileIds = [
    ...new Set(
      intents.flatMap((intent) =>
        intent.profileId === null ? [] : [intent.profileId],
      ),
    ),
  ].sort();
  if (profileIds.length > 0) {
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM "QualityProfile" WHERE id IN (${Prisma.join(profileIds)}) ORDER BY id FOR SHARE`,
    );
  }
  const profiles =
    profileIds.length === 0
      ? []
      : await tx.qualityProfile.findMany({
          where: { id: { in: profileIds } },
        });
  const profileById = new Map(profiles.map((profile) => [profile.id, profile]));
  for (const entry of parsed)
    assertEntryProfiles(entry, intentByMediaId, profileById, generations);
}

export async function stageAuthorizedPlan(
  context: PublicationContext,
  input: {
    attemptId: string;
    mediaIds: string[];
    plan: FilePlanEntry[];
    seriesPackBatch?: SeriesPackStagingSettlementV1;
    ordinaryBatch?: {
      operationId: string;
      batchIndex: number;
      filePlanHash: string;
    };
  },
) {
  const authorize = async (tx: Transaction) => {
    await lockAcquisitionMedia(tx, input.mediaIds);
    if (!(await context.enabled.acquisition()))
      throw new FileGuardError("acquisition_disabled");
    await assertAcquisition(tx, input.attemptId, {
      serverMachineId: context.serverMachineId,
      libraryManagement: context.libraryManagement,
    });
    const current = await tx.acquisitionAttempt.findUniqueOrThrow({
      where: { id: input.attemptId },
    });
    if (input.ordinaryBatch !== undefined) {
      if (
        (current.coordinatorOperationId ?? current.operationId) !==
          input.ordinaryBatch.operationId ||
        identityHash(current.filePlan) !== input.ordinaryBatch.filePlanHash ||
        identityHash(FilePlanSchema.parse(current.filePlan)) !==
          identityHash(input.plan)
      )
        throw new FileGuardError("staging_plan_changed");
      const generations = GenerationsSchema.parse(current.generations);
      await assertPlanProfiles(tx, input.plan, generations);
    }
    await assertPlanEdition(tx, current, input.plan);
    await input.seriesPackBatch?.assertCurrent(tx, current);
    return publicationActiveGuard(context);
  };
  let assertAuthority = await context.db.$transaction(authorize, {
    timeout: 30_000,
    maxWait: 10_000,
  });
  const preparations: {
    entry: FilePlanEntry;
    operations: FileOperations;
    prepared: PreparedImport;
  }[] = [];
  const entries =
    input.ordinaryBatch === undefined
      ? input.plan
      : input.plan.slice(
          input.ordinaryBatch.batchIndex * ORDINARY_STAGING_BATCH_SIZE,
          (input.ordinaryBatch.batchIndex + 1) * ORDINARY_STAGING_BATCH_SIZE,
        );
  for (const entry of entries) {
    const operations = new FileOperations(context.roots[entry.libraryKind], {
      authorize: () =>
        Promise.reject(new Error("Prepared import cannot publish")),
      checkpoint: context.checkpoint,
      beforeEffect: () => {
        assertPublicationActive(context);
        assertAuthority();
      },
      ...(context.minimumFreeBytes === undefined
        ? {}
        : { minimumFreeBytes: context.minimumFreeBytes }),
      ...(context.verifyPlexExclusion === undefined
        ? {}
        : { verifyPlexExclusion: context.verifyPlexExclusion }),
    });
    const prepared = await operations.prepareImport(importDescriptor(entry));
    preparations.push({ entry, operations, prepared });
    await context.checkpoint("staging-prepared");
  }
  await context.db.$transaction(
    async (tx) => {
      assertAuthority = await authorize(tx);
      const staged = [];
      for (const { entry, operations, prepared } of preparations) {
        const manifest = await operations.commitPreparedImport(prepared, {
          authorize: () => {
            assertAuthority();
            return Promise.resolve();
          },
          beforeEffect: () => {
            assertPublicationActive(context);
            assertAuthority();
          },
        });
        assertAuthority();
        if (input.seriesPackBatch !== undefined)
          staged.push({ entry, manifest });
      }
      await input.seriesPackBatch?.settle(tx, staged);
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
}
