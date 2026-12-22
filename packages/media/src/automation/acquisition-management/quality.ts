import { PublicReleaseAttributesSchema } from "#shared/api.ts";
import type { ReleaseCandidate } from "#generated/prisma/client.ts";
import type { QualityProfile, ReleaseAttributes } from "#shared/contract.ts";
import type { DefaultAcquisitionIdentity } from "#shared/acquisition/library-management.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { effectiveCandidate } from "#domain/acquisition-identity/effective.ts";
import { chooseUpgrade } from "#domain/quality.ts";
import { currentRelease } from "#automation/acquisition-candidates.ts";
import {
  isUpgradeLocked,
  type UpgradeLockReader,
} from "#automation/variants/acquisition-filter.ts";

export type CandidateUpgradeInput = {
  release: ReleaseCandidate;
  identity: DefaultAcquisitionIdentity | null;
  profile: QualityProfile;
  mediaIds: string[];
  selectedReleaseId?: string | undefined;
  force?: boolean | undefined;
};

/** Evaluates upgrade-lock and quality rules for a candidate with explicit manual-grab overrides. */
export async function evaluateCandidateUpgradeAllowed(
  deps: {
    db: UpgradeLockReader;
    readCurrent: (mediaId: string) => Promise<ReleaseAttributes | null>;
  },
  input: CandidateUpgradeInput,
): Promise<boolean> {
  const manualSelection =
    input.selectedReleaseId !== undefined &&
    input.selectedReleaseId === input.release.id;
  const raw = {
    id: input.release.id,
    providerId: input.release.providerId,
    title: input.release.title,
    ...PublicReleaseAttributesSchema.parse(input.release.attributes),
  };
  const candidate =
    input.identity === null ? raw : effectiveCandidate(raw, input.identity);
  for (const mediaId of input.mediaIds) {
    if (!manualSelection && (await isUpgradeLocked(deps.db, mediaId)))
      return false;
    if (
      input.force !== true &&
      !chooseUpgrade({
        phase: "listing",
        candidate,
        current: await deps.readCurrent(mediaId),
        profile: input.profile,
        mediaIds: [mediaId],
      }).upgrade
    )
      return false;
  }
  return true;
}

/** Every episode in a pack must improve under the actual captured profile. */
export function candidateUpgradeAllowed(
  context: MediaAutomationContext,
  input: CandidateUpgradeInput,
) {
  return evaluateCandidateUpgradeAllowed(
    {
      db: context.db,
      readCurrent: (mediaId) => currentRelease(context, mediaId),
    },
    input,
  );
}
