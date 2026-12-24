import { seriesPackIdentityV1 } from "#shared/acquisition/library-management.ts";
import type { AcquisitionAttempt } from "#generated/prisma/client.ts";
import { FilePlanSchema } from "#automation/files/types.ts";
import { hasUpgradeOverlap } from "#automation/files/paths/upgrade-overlap.ts";

export function observationStatus(
  attempt: AcquisitionAttempt,
  ready: boolean,
  recorded: boolean | "stale",
) {
  if (recorded === false)
    return { status: "obsolete" as const, reason: "intent_changed" };
  if (recorded === "stale" || !ready)
    return { status: "downloading" as const, reason: null };
  return {
    status: "ready" as const,
    reason:
      seriesPackIdentityV1(attempt.identityEvidence) === null
        ? null
        : "series_pack_publication_v1",
  };
}

export function committedAcquisition(attempt: AcquisitionAttempt) {
  const upgradeOverlap =
    attempt.state === "imported" &&
    attempt.filePlan !== null &&
    hasUpgradeOverlap(FilePlanSchema.parse(attempt.filePlan));
  return {
    status: "ready" as const,
    reason: "resume_committed_publication",
    ...(upgradeOverlap
      ? {
          upgradeOverlap: true as const,
          ...(seriesPackIdentityV1(attempt.identityEvidence) === null
            ? {}
            : { boundedSeriesPack: true as const }),
        }
      : {}),
  };
}
