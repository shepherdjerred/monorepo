import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import type { MovieAttemptOperationV4 } from "#shared/movie-editions/lifecycle/automation-v4.ts";
import type { MovieChoiceAccess } from "#infrastructure/movie-editions/access.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import {
  MovieServingPlexV2Schema,
  type VerifiedMovieServingPlexV2,
} from "#shared/movie-editions/plex-v2.ts";
import { MoviePlexReceiptSchema } from "#shared/movie-editions/management/plex.ts";
import type { PlexBindingExecution } from "#shared/plex-binding/activities.ts";
import {
  PlexBindingSnapshotSchema,
  type PlexAssociation,
  type PlexBindingFreshness,
  type PlexBindingScope,
  type PlexBindingSnapshot,
  type PlexPhysicalGroup,
  type PlexPointerExpected,
} from "#shared/plex-binding/contract.ts";
import type { PlexBindingExpected } from "#shared/plex-binding/expected.ts";
import type { MovieEditionScope } from "#shared/movie-editions/registry.ts";
import type { MoviePublicationAssetV2 } from "#shared/movie-editions/publication-v2.ts";
import type { PlexCanonicalTarget } from "#shared/plex-binding/canonical.ts";
import type { readPlexDefinition } from "#infrastructure/plex-binding/read.ts";
import {
  bindPlexTransactionDeadline,
  plexBindingFreshness,
} from "#infrastructure/plex-binding/freshness.ts";
import { replacePlexClaims } from "#infrastructure/plex-binding/claims.ts";
import { writePlexBindingPointers } from "#infrastructure/plex-binding/commit.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { invalidateMoviePlexConsequences } from "./consequences.ts";
import { captureMoviePlexExpectedV2 } from "./expected.ts";
import { recordVerifiedPublication } from "#automation/reconciliation/upgrade-cleanup.ts";
import {
  moviePlexAttemptParentV2,
  moviePlexCommandParentV2,
  readMoviePlexReceiptV2,
} from "./receipt.ts";

/** Same locked transaction as scoped availability and its immutable completed-command receipt. */
export async function commitMoviePlexV2(
  tx: Prisma.TransactionClient,
  input: {
    input: MovieAttemptOperationV4;
    access: MovieChoiceAccess;
    expected: PlexBindingExpected;
    verified: VerifiedMovieServingPlexV2;
    observed: { wall: number; monotonic: number };
    execution?: PlexBindingExecution;
  },
  budget: PublicationAuthorityReadBudget,
) {
  const current = await captureMoviePlexExpectedV2(
    tx,
    input.input,
    input.access,
    {
      budget,
      ...(input.execution === undefined ? {} : { execution: input.execution }),
    },
  );
  const { freshness, ...body } = input.verified;
  const observation = MovieServingPlexV2Schema.parse(body);
  freshness.assertActive();
  current.authority.freshness.assertActive();
  if (identityHash(current.expected) !== identityHash(input.expected))
    throw new PlexBindingProtection("scope_changed");
  const association = assertMoviePlexObservation(
    current.expected,
    observation,
    freshness.expiresAtMs,
  );
  const guarded = plexBindingFreshness({
    observed: input.observed,
    expiresAtMs: Math.min(
      freshness.expiresAtMs,
      current.authority.freshness.expiresAtMs,
      current.leaseExpiresAtMs,
    ),
    guards: [freshness, current.authority.freshness],
  });
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"media-plex-binding:" + input.access.serverMachineId},0))::text`;
  await bindPlexTransactionDeadline(tx, guarded);
  const { evidence, hash } = await persistMoviePlexAssociationEvidence(tx, {
    scope: input.input.scope,
    assetId: current.asset.id,
    serverMachineId: input.access.serverMachineId,
    association,
    budget,
    mismatchMessage: "Movie Plex immutable evidence insert changed",
  });
  const prior = current.expected.previous[0];
  if (prior === undefined)
    throw new Error("Movie Plex previous pointer missing");
  const binding = PlexBindingSnapshotSchema.parse({
    scope: association.scope,
    evidenceId: evidence.id,
    associationHash: hash,
    revision:
      prior.revision + (prior.evidence?.associationHash === hash ? 0 : 1),
  });
  await applyMoviePlexRebind(tx, {
    serverMachineId: input.access.serverMachineId,
    oldGroups: current.expected.oldGroups,
    expected: current.expected,
    association,
    evidenceId: evidence.id,
    hash,
    binding,
    verification: observation.verification,
    freshness: guarded,
  });
  if (prior.evidence?.associationHash !== hash) {
    await invalidateMoviePlexConsequences(tx, association.scope, guarded);
  }
  const timestamp = new Date();
  await tx.libraryAsset.updateMany({
    where: { id: current.asset.id, plexPublishedAt: null },
    data: { plexPublishedAt: timestamp },
  });
  const published = await tx.libraryAsset.findUniqueOrThrow({
    where: { id: current.asset.id },
    select: { plexPublishedAt: true },
  });
  budget.consume(1);
  if (published.plexPublishedAt === null)
    throw new Error("Verified movie publication timestamp missing");
  await recordVerifiedPublication(
    tx,
    [current.asset.id],
    current.attempt.recoveryEpoch,
    input.input.scope,
  );
  await markMovieScopeAvailable(tx, association.scope);
  const publication = current.publication;
  const receipt = MoviePlexReceiptSchema.parse({
    schemaVersion: current.attempt.sponsorRequestId === null ? 3 : 2,
    input: input.input,
    command: moviePlexCommandParentV2(current.command),
    attempt: moviePlexAttemptParentV2(current.attempt),
    publication: {
      transitionId: publication.reference.transitionId,
      intentHash: publication.reference.intentHash,
      outcomeHash: publication.outcomeHash,
    },
    expected: current.expected,
    observation,
    binding,
    publishedAt: published.plexPublishedAt.toISOString(),
    committedAt: new Date().toISOString(),
  });
  const envelope = {
    receiptHash: identityHash(receipt),
    receipt: z.json().parse(receipt),
  };
  const marker =
    receipt.schemaVersion === 2 ? "moviePlexReceiptV2" : "moviePlexReceiptV3";
  const updated =
    await tx.$executeRaw`UPDATE "Operation" SET result=COALESCE(result,'{}'::jsonb) || jsonb_build_object(${marker}::text,${JSON.stringify(envelope)}::jsonb) WHERE id=${input.input.operationId} AND NOT (COALESCE(result,'{}'::jsonb) ? 'moviePlexReceiptV2') AND NOT (COALESCE(result,'{}'::jsonb) ? 'moviePlexReceiptV3')`;
  if (updated !== 1)
    throw new Error("Movie Plex completion was already recorded");
  guarded.assertActive();
  const stored = await readMoviePlexReceiptV2(tx, input.input, budget);
  if (identityHash(stored) !== identityHash(receipt))
    throw new Error("Movie Plex completed receipt insert changed");
  return receipt;
}

function assertMoviePlexObservation(
  expected: PlexBindingExpected,
  observation: z.infer<typeof MovieServingPlexV2Schema>,
  expiresAtMs: number,
) {
  const association = observation.associations[0];
  const target = expected.targets[0];
  if (
    identityHash(association.group) !== identityHash(expected.newGroups[0]) ||
    association.canonicalIdentityHash !== target?.canonicalIdentityHash ||
    association.numberingHash !== target.numberingHash ||
    identityHash(association.definition) !== identityHash(target.definition) ||
    identityHash(expected.access) !== identityHash([association.access]) ||
    Date.parse(observation.verification.expiresAt) > expiresAtMs
  )
    throw new Error("Movie Plex observation differs from captured authority");
  return association;
}

export async function persistMoviePlexAssociationEvidence(
  tx: Prisma.TransactionClient,
  input: {
    scope: Pick<PlexBindingScope, "mediaId" | "edition">;
    assetId: string;
    serverMachineId: string;
    association: PlexAssociation;
    budget: PublicationAuthorityReadBudget;
    mismatchMessage: string;
  },
) {
  const hash = identityHash(input.association);
  await tx.plexAssociationEvidence.createMany({
    data: [
      {
        id: crypto.randomUUID(),
        mediaId: input.scope.mediaId,
        edition: input.scope.edition,
        assetId: input.assetId,
        serverMachineId: input.serverMachineId,
        associationHash: hash,
        evidence: z.record(z.string(), z.json()).parse(input.association),
      },
    ],
    skipDuplicates: true,
  });
  const evidence = await tx.plexAssociationEvidence.findUniqueOrThrow({
    where: {
      mediaId_edition_associationHash: {
        mediaId: input.scope.mediaId,
        edition: input.scope.edition,
        associationHash: hash,
      },
    },
  });
  input.budget.consume(1);
  if (
    identityHash(evidence.evidence) !== hash ||
    evidence.assetId !== input.assetId ||
    evidence.serverMachineId !== input.serverMachineId
  )
    throw new Error(input.mismatchMessage);
  return { evidence, hash };
}

export async function applyMoviePlexRebind(
  tx: Prisma.TransactionClient,
  input: {
    serverMachineId: string;
    oldGroups: PlexPhysicalGroup[];
    expected: Pick<PlexBindingExpected, "previous">;
    association: PlexAssociation;
    evidenceId: string;
    hash: string;
    binding: PlexBindingSnapshot;
    verification: { startedAt: string; completedAt: string };
    freshness: PlexBindingFreshness;
  },
) {
  await replacePlexClaims(
    tx,
    {
      serverMachineId: input.serverMachineId,
      oldGroups: input.oldGroups,
      members: [
        {
          association: input.association,
          evidenceId: input.evidenceId,
          associationHash: input.hash,
        },
      ],
    },
    input.freshness,
  );
  await writePlexBindingPointers(
    tx,
    {
      expected: input.expected,
      bindings: [input.binding],
      startedAt: input.verification.startedAt,
      completedAt: input.verification.completedAt,
    },
    input.freshness,
  );
}

export async function markMovieScopeAvailable(
  tx: Prisma.TransactionClient,
  scope: PlexBindingScope,
) {
  await tx.mediaIntent.update({
    where: { mediaId_edition: scope },
    data: { availability: "available" },
  });
  await tx.mediaItem.update({
    where: { id: scope.mediaId },
    data: {
      version: { increment: 1 },
      ...(scope.edition === "default"
        ? { availability: "available" as const }
        : {}),
    },
  });
}

export function movieRebindPlexExpectedFields(input: {
  scope: MovieEditionScope;
  access: MovieChoiceAccess;
  mediaVersion: number;
  target: { version: number; generation: number; automationEpoch: number };
  definition: Awaited<ReturnType<typeof readPlexDefinition>>;
  canonical: Pick<
    PlexCanonicalTarget,
    "canonicalIdentityHash" | "numberingHash"
  >;
  previousPointer: PlexPointerExpected;
  asset: Pick<
    MoviePublicationAssetV2,
    "id" | "version" | "checksum" | "sizeBytes" | "path"
  >;
  ownershipEpoch: number;
}) {
  const bindingScope = {
    mediaId: input.scope.mediaId,
    edition: input.scope.edition,
  };
  return {
    access: [
      {
        serverMachineId: input.access.serverMachineId,
        sectionId: input.access.movieSectionId,
        sectionType: "movie" as const,
      },
    ],
    targets: [
      {
        scope: bindingScope,
        editionRootId: input.scope.rootMediaId,
        mediaVersion: input.mediaVersion,
        intentVersion: input.target.version,
        generation: input.target.generation,
        automationEpoch: input.target.automationEpoch,
        definition: input.definition,
        canonicalIdentityHash: input.canonical.canonicalIdentityHash,
        numberingHash: input.canonical.numberingHash,
      },
    ],
    previous: [input.previousPointer],
    oldGroups: [],
    newGroups: [
      {
        assetId: input.asset.id,
        assetVersion: input.asset.version,
        checksum: input.asset.checksum,
        sizeBytes: input.asset.sizeBytes,
        canonicalPath: input.asset.path,
        ownershipEpoch: input.ownershipEpoch,
        canonicalRootId: input.scope.rootMediaId,
        edition: input.scope.edition,
        coverage: [bindingScope],
        coverageHash: identityHash([bindingScope]),
      },
    ],
  };
}
