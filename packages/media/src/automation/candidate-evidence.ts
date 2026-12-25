import { Prisma } from "#generated/prisma/client.ts";
import { candidateSourceEvidence } from "#infrastructure/acquisition-identity/source-evidence.ts";
import type { MediaAutomationContext } from "./context.ts";
import type { ReleaseAttributes } from "#shared/contract.ts";
import { PublicReleaseAttributesSchema } from "#shared/api.ts";
import { StoredCandidateSchema } from "./providers.ts";
import type { ProviderCandidate } from "#integrations/providers.ts";
import type { ReleaseEvaluation } from "#domain/release-evaluation.ts";
import { nextProviderAvailability } from "#domain/provider-availability.ts";
import type { ReleaseCandidate } from "#generated/prisma/client.ts";

function identity(attributes: ReleaseAttributes): string {
  return JSON.stringify({
    title: attributes.title,
    providerId: attributes.providerId,
    mediaIds: [...attributes.mediaIds].sort(),
    identityConfidence: attributes.identityConfidence,
    quality: attributes.quality,
    codec: attributes.codec,
    audioLanguages: [...attributes.audioLanguages].sort(),
    sizeBytes: attributes.sizeBytes,
    scoreTags: [...attributes.scoreTags].sort(),
  });
}
export function candidateSourceIdentity(source: ProviderCandidate): string {
  return JSON.stringify({
    providerId: source.providerId,
    providerReleaseId: source.providerReleaseId,
    title: source.title,
    sizeBytes: source.sizeBytes,
    infoHash: source.infoHash.toLowerCase(),
    download: source.download,
    ...(source.references === undefined
      ? {}
      : { references: source.references }),
    ...(source.editionEvidence === undefined
      ? {}
      : { editionEvidence: source.editionEvidence }),
  });
}

/** Refresh only volatile availability after rechecking the exact retained source. */
export async function refreshRetainedAvailability(
  context: MediaAutomationContext,
  releaseId: string,
  source: ProviderCandidate,
) {
  return context.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "ReleaseCandidate" WHERE id = ${releaseId} FOR UPDATE`;
    const release = await tx.releaseCandidate.findUniqueOrThrow({
      where: { id: releaseId },
    });
    if (release.encryptedSource === null) return false;
    const retained = StoredCandidateSchema.parse(
      JSON.parse(
        context.cipher.decrypt(
          release.encryptedSource,
          `release:${release.providerId}:${release.providerReleaseId}`,
        ),
      ),
    );
    if (candidateSourceIdentity(retained) !== candidateSourceIdentity(source))
      return false;
    await updateAvailability(tx, release, source);
    return true;
  });
}

async function updateAvailability(
  tx: Prisma.TransactionClient,
  release: Pick<ReleaseCandidate, "id" | "availability">,
  source: ProviderCandidate,
) {
  const observedAt =
    source.availabilityObservedAtV1 === undefined
      ? new Date()
      : new Date(source.availabilityObservedAtV1);
  const availability = nextProviderAvailability(
    release.availability,
    source,
    observedAt,
  );
  if (availability !== null)
    await tx.releaseCandidate.update({
      where: { id: release.id },
      data: { availability },
    });
}

/** Source, metadata and evidence form one snapshot. FK claims serialize against this row lock. */
export async function persistCandidateSnapshot(
  context: MediaAutomationContext,
  input: {
    source: ProviderCandidate;
    attributes: ReleaseAttributes;
    evaluation: ReleaseEvaluation;
    searchedForMediaId?: string;
  },
): Promise<ReleaseAttributes | null> {
  const { source, attributes: next, evaluation } = input;
  if (
    source.title !== next.title ||
    source.sizeBytes !== next.sizeBytes ||
    source.providerId !== next.providerId
  )
    throw new Error("Candidate source and attributes disagree");
  const aad = `release:${source.providerId}:${source.providerReleaseId}`;
  return context.db.$transaction(async (tx) => {
    // Episodes of one show share search pages, so several can save the same new
    // listing at once. The insert waits for the first one and then does nothing.
    await tx.releaseCandidate.createMany({
      data: [
        {
          id: next.id,
          providerId: source.providerId,
          providerReleaseId: source.providerReleaseId,
          title: next.title,
          mediaIds: [...next.mediaIds],
          searchedForMediaIds:
            input.searchedForMediaId === undefined
              ? []
              : [input.searchedForMediaId],
          sourceEvidence: candidateSourceEvidence(source),
          attributes: PublicReleaseAttributesSchema.parse(next),
          evaluation,
          encryptedSource: context.cipher.encrypt(JSON.stringify(source), aad),
        },
      ],
      skipDuplicates: true,
    });
    const { id: releaseId } = await tx.releaseCandidate.findUniqueOrThrow({
      where: {
        providerId_providerReleaseId: {
          providerId: source.providerId,
          providerReleaseId: source.providerReleaseId,
        },
      },
      select: { id: true },
    });
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM "ReleaseCandidate" WHERE id = ${releaseId} FOR UPDATE`,
    );
    const row = await tx.releaseCandidate.findUniqueOrThrow({
      where: { id: releaseId },
    });
    const current = {
      id: row.id,
      providerId: row.providerId,
      title: row.title,
      ...PublicReleaseAttributesSchema.parse(row.attributes),
    };
    if (row.encryptedSource === null) return null;
    const previousSource = StoredCandidateSchema.parse(
      JSON.parse(context.cipher.decrypt(row.encryptedSource, aad)),
    );
    if (
      candidateSourceIdentity(previousSource) !==
      candidateSourceIdentity(source)
    )
      return null;
    const claimed =
      (await tx.acquisitionAttempt.count({ where: { releaseId } })) > 0;
    // The listing is the evidence; what its name means is a reading of it. An
    // unclaimed listing takes a better reading, such as the right show's after
    // another show's search saved it, but never loses an exact one.
    if (
      identity(current) !== identity(next) &&
      (claimed || next.identityConfidence !== "exact")
    )
      return null;
    await updateAvailability(tx, row, source);
    if (claimed) return current;
    const attributes = PublicReleaseAttributesSchema.parse(next);
    await tx.releaseCandidate.update({
      where: { id: releaseId },
      data: {
        mediaIds: [...next.mediaIds],
        attributes,
        evaluation,
        encryptedSource: context.cipher.encrypt(JSON.stringify(source), aad),
        searchedForMediaIds: [
          ...new Set([
            ...row.searchedForMediaIds,
            ...(input.searchedForMediaId === undefined
              ? []
              : [input.searchedForMediaId]),
          ]),
        ].slice(0, 100),
        sourceEvidence: candidateSourceEvidence(source),
      },
    });
    return { ...next, id: releaseId };
  });
}
