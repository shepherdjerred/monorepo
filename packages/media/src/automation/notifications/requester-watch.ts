import type { Prisma } from "#generated/prisma/client.ts";
import {
  boundRequesterWatch,
  type BoundMediaCohort,
} from "#automation/retention/binding.ts";
import { RETENTION_DEFAULTS } from "#domain/retention.ts";
import { householdRetentionState } from "#infrastructure/request-interest/protection.ts";

export type RequesterWatchContext = {
  binding?: { cohort: BoundMediaCohort } | undefined;
};

async function memberInterestsReleased(
  tx: Prisma.TransactionClient,
  mediaId: string,
): Promise<boolean> {
  const household = await householdRetentionState(tx, mediaId, "default");
  if (household.reason !== null) return false;
  const claims = household.recipients;
  const observations: Awaited<ReturnType<typeof boundRequesterWatch>>[] = [];
  for (const claim of claims) {
    observations.push(await boundRequesterWatch(tx, mediaId, claim.userId));
  }
  const watchRequiredUsers = new Set(
    household.roots
      .filter(
        (root) =>
          root.interestReleaseReason === "watched" ||
          root.interestReleaseReason === "series_finished",
      )
      .map((root) => root.userId),
  );
  const now = Date.now();
  return (
    claims.length > 0 &&
    claims.every((claim) =>
      observations.some(
        (observation) =>
          observation !== null &&
          (!watchRequiredUsers.has(claim.userId) || observation.watched) &&
          observation.userId === claim.userId &&
          Date.parse(observation.observedAt) <= now &&
          now - Date.parse(observation.observedAt) <=
            RETENTION_DEFAULTS.maximumWatchAgeMs,
      ),
    )
  );
}

export async function allHouseholdInterestsReleased(
  tx: Prisma.TransactionClient,
  context: RequesterWatchContext,
): Promise<boolean> {
  const binding = context.binding;
  if (binding === undefined) return false;
  for (const member of binding.cohort.original) {
    if (!(await memberInterestsReleased(tx, member.binding.mediaId)))
      return false;
  }
  return true;
}
