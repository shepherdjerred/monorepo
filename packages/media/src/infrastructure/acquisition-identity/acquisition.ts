import { coordinateBlockers, sourceIdentityProof } from "./evaluation.ts";
import { assertDefaultAcquisitionEdition } from "#infrastructure/editions/acquisition.ts";
import type { IdentityDecision } from "#shared/acquisition/identity.ts";
import { z } from "zod";
import type { Prisma, ReleaseCandidate } from "#generated/prisma/client.ts";
import { MediaError } from "#application/errors.ts";
import { AcquisitionIdentitySnapshotSchema } from "#shared/acquisition/identity.ts";
import {
  ManagedSeriesAcquisitionIdentitySchema,
  SeriesPackPersonalIdentityV1Schema,
  SeriesPackManagedIdentityV1Schema,
  type LibrarySeriesManagement,
} from "#shared/acquisition/library-management.ts";
import { PublicReleaseAttributesSchema } from "#shared/api.ts";
import {
  buildCanonicalIdentity,
  candidateDigest,
  identityHash,
} from "./snapshot.ts";
import { assertIdentityDecision } from "./authority.ts";
import { assertAutomaticIdentity } from "./automatic.ts";
import { captureSponsorAuthority } from "./sponsor.ts";
import type { LibraryManagementInvocation } from "./library-policy.ts";
import {
  selectedSeriesPackCandidateV1,
  readSeriesPackSelectionV1,
} from "./series-pack/selection.ts";
import { selectedSeriesPackIdentityV1 } from "./series-pack/factory.ts";

export async function operationCoverage(
  tx: Prisma.TransactionClient,
  operationId: string,
  release: ReleaseCandidate,
  invocation?: LibraryManagementInvocation,
): Promise<string[]> {
  const row = await tx.operation.findUniqueOrThrow({
    where: { id: operationId },
  });
  if (readSeriesPackSelectionV1(row) !== null) {
    if (invocation === undefined)
      throw new Error(
        "Selected series pack needs its original caller allowance",
      );
    const selected = await selectedSeriesPackCandidateV1(tx, {
      operation: row,
      release,
    });
    if (selected === null)
      throw new Error("Actual series pack selection disappeared");
    return selected.value.attributes.mediaIds;
  }
  const input = z
    .object({
      identityDecision: z
        .object({
          releaseId: z.uuid(),
          coverage: z.array(z.uuid()).min(1).max(100),
        })
        .optional(),
    })
    .parse(row.payload);
  if (input.identityDecision === undefined) return release.mediaIds;
  if (input.identityDecision.releaseId !== release.id)
    throw new Error("Selected identity decision has wrong release");
  return input.identityDecision.coverage;
}

type IdentityInput = {
  operationId: string;
  sponsorRequestId: string | null;
  management?: LibrarySeriesManagement;
  epoch: number;
  mediaIds: string[];
  serverMachineId?: string;
  libraryManagement?: LibraryManagementInvocation | undefined;
};

async function reviewedDecision(
  tx: Prisma.TransactionClient,
  input: IdentityInput,
) {
  const decision = await assertIdentityDecision(tx, input.operationId);
  if (decision !== null)
    await assertReviewedGenerations(tx, input.operationId, decision);
  return decision;
}

export async function acquisitionIdentity(
  tx: Prisma.TransactionClient,
  release: ReleaseCandidate,
  input: IdentityInput,
) {
  await assertDefaultAcquisitionEdition(tx, {
    releaseId: release.id,
    mediaIds: input.mediaIds,
  });
  const sponsorAuthority =
    release.sourceEvidence === null || input.management !== undefined
      ? null
      : await captureSponsorAuthority(tx, {
          ...input,
          sponsorRequestId: z.uuid().parse(input.sponsorRequestId),
        });
  if (
    input.management !== undefined &&
    (input.sponsorRequestId !== null || release.sourceEvidence === null)
  )
    throw new Error(
      "Managed library acquisition needs its own actual retained source and no request sponsor",
    );
  const decision = await reviewedDecision(tx, input);
  if (release.sourceEvidence === null) {
    if (decision !== null)
      throw new MediaError(
        "identity_source_missing",
        "Selected source evidence is missing",
        409,
      );
    return null;
  }
  const canonical = await buildCanonicalIdentity(tx, input.mediaIds);
  const root = await tx.mediaItem.findUniqueOrThrow({
    where: {
      id:
        canonical.kind === "movie"
          ? canonical.mediaId
          : canonical.coordinates.seriesId,
    },
  });
  const sourceProof = sourceIdentityProof(root, release);
  const pack = await selectedSeriesPackIdentityV1(tx, release, {
    ...input,
    canonical,
  });
  await assertSelectedCoordinates(tx, {
    canonical,
    release,
    mediaIds: input.mediaIds,
    pack,
    decision,
  });
  const digest = candidateDigest(release);
  if (
    decision !== null &&
    (decision.candidateDigest !== digest ||
      decision.recoveryEpoch !== input.epoch)
  )
    throw new MediaError(
      "identity_source_changed",
      "Reviewed release or recovery epoch changed",
      409,
    );
  const common = {
    source: {
      releaseId: release.id,
      candidateDigest: digest,
      ...(pack === undefined ? {} : { seriesPackV1: pack.captured }),
    },
    proof:
      decision === null
        ? {
            kind: "automatic",
            ...sourceProof,
            evidenceHash: identityHash({ canonical, digest }),
          }
        : {
            kind: "owner",
            decisionOperationId: input.operationId,
            decisionHash: decision.evidenceHash,
          },
    canonical,
    coverage: [...input.mediaIds].sort(),
    birthEpoch: input.epoch,
  };
  const personalParser =
    pack === undefined
      ? AcquisitionIdentitySnapshotSchema
      : SeriesPackPersonalIdentityV1Schema;
  const managedParser =
    pack === undefined
      ? ManagedSeriesAcquisitionIdentitySchema
      : SeriesPackManagedIdentityV1Schema;
  return input.management === undefined
    ? personalParser.parse({
        schemaVersion: 1,
        ...common,
        sponsorRequestId: input.sponsorRequestId,
        sponsorAuthority,
      })
    : managedParser.parse({
        schemaVersion: 4,
        ...common,
        management: input.management,
      });
}

async function assertSelectedCoordinates(
  tx: Prisma.TransactionClient,
  input: {
    canonical: Parameters<typeof coordinateBlockers>[1];
    release: ReleaseCandidate;
    mediaIds: string[];
    pack: Awaited<ReturnType<typeof selectedSeriesPackIdentityV1>>;
    decision: IdentityDecision | null;
  },
) {
  const { canonical, release, mediaIds, pack, decision } = input;
  const blockers =
    pack === undefined
      ? await coordinateBlockers(tx, canonical, release.title, mediaIds)
      : [];
  if (blockers.length > 0)
    throw new MediaError(
      blockers[0] ?? "identity_coverage_changed",
      "Release coordinates do not match complete selected coverage",
      409,
    );
  const attributes =
    pack?.value.attributes ??
    PublicReleaseAttributesSchema.parse(release.attributes);
  if (decision === null && pack === undefined)
    await assertAutomaticIdentity(tx, release, canonical);
  if (decision === null && attributes.identityConfidence !== "exact")
    throw new MediaError(
      "identity_unconfirmed",
      "Release identity needs owner confirmation",
      409,
    );
}
async function assertReviewedGenerations(
  tx: Prisma.TransactionClient,
  operationId: string,
  decision: IdentityDecision,
) {
  const operation = await tx.operation.findUniqueOrThrow({
    where: { id: operationId },
  });
  const payload = z
    .object({ mediaId: z.uuid(), generation: z.number().int() })
    .parse(operation.payload);
  const intents = await tx.mediaIntent.findMany({
    where: { edition: "default", mediaId: { in: decision.coverage } },
  });
  if (
    decision.reviewedMedia.some(
      (row) =>
        (intents.find((intent) => intent.mediaId === row.id)?.generation ??
          0) !==
        (row.id === payload.mediaId ? payload.generation : row.generation),
    )
  )
    throw new MediaError(
      "identity_intent_changed",
      "Reviewed household intent changed before acquisition",
      409,
    );
}
