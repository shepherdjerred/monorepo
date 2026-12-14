import type { Prisma } from "#generated/prisma/client.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { PublicReleaseAttributesSchema } from "#shared/api.ts";
import type { QualityProfile } from "#shared/contract.ts";
import { chooseUpgrade } from "#domain/quality.ts";
import { providerCandidateAdmission } from "#automation/provider-selection.ts";
import { candidateUpgradeAllowed } from "./quality.ts";

/** Existing reservations drain on their captured rules. A fresh one must not
 * keep a retired profile busy across the next guide sync. */
async function profileAllowsReservation(
  context: MediaAutomationContext,
  tx: Prisma.TransactionClient,
  profile: QualityProfile,
) {
  const budget =
    context.movieManagement?.budget ?? context.libraryManagement?.budget;
  budget?.consume(1);
  // Retirement sets the replacement pointer without incrementing the version.
  const [current] = await tx.$queryRaw<
    { version: number; replacedByProfileId: string | null }[]
  >`SELECT version, "replacedByProfileId" FROM "QualityProfile" WHERE id = ${profile.id} FOR SHARE`;
  if (current === undefined)
    throw new Error("Acquisition target lost its quality profile");
  return (
    current.replacedByProfileId === null && current.version === profile.version
  );
}

export async function reserveProviderUpgradeAllowed(
  context: MediaAutomationContext,
  input: Parameters<typeof candidateUpgradeAllowed>[1] & {
    mediaId: string;
    epoch: number;
  },
  tx: Prisma.TransactionClient,
) {
  if (!(await profileAllowsReservation(context, tx, input.profile)))
    return false;
  if (!(await candidateUpgradeAllowed(context, input))) return false;
  const listing = {
    candidate: {
      id: input.release.id,
      providerId: input.release.providerId,
      title: input.release.title,
      ...PublicReleaseAttributesSchema.parse(input.release.attributes),
    },
    current: null,
    profile: input.profile,
    mediaIds: input.mediaIds,
    phase: "listing" as const,
  };
  const admission = await providerCandidateAdmission(
    context,
    {
      releaseId: input.release.id,
      mediaId: input.mediaId,
      mediaIds: input.mediaIds,
      epoch: input.epoch,
      profile: input.profile,
      rank: chooseUpgrade(listing).evaluation.qualityRank,
    },
    tx,
  );
  return admission.accepted;
}

export async function reserveMovieProviderUpgradeAllowed(
  context: MediaAutomationContext,
  input: Parameters<typeof chooseUpgrade>[0] & {
    mediaId: string;
    releaseId: string;
    edition: string;
  },
  tx: Prisma.TransactionClient,
) {
  if (!(await profileAllowsReservation(context, tx, input.profile)))
    return false;
  const listing = { ...input, phase: "listing" as const };
  const chosen = chooseUpgrade(listing);
  if (!chosen.upgrade) return false;
  const admission = await providerCandidateAdmission(
    context,
    {
      releaseId: input.releaseId,
      mediaId: input.mediaId,
      edition: input.edition,
      profile: input.profile,
      rank: chosen.evaluation.qualityRank,
    },
    tx,
  );
  return admission.accepted;
}
