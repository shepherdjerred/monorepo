import { z } from "zod";
import { Prisma, type MediaIntent } from "#generated/prisma/client.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { QualityRulesSchema } from "#shared/api.ts";
import type { QualityGuideKind } from "#shared/quality-guide/contract.ts";

export const QUALITY_PROFILE_ASSIGNED = "quality_profile_assigned";
export const LIBRARY_SERIES_EPISODE_MONITORED =
  "library_series_episode_monitored_v1";

type ProfileTarget = Pick<
  MediaIntent,
  "mediaId" | "edition" | "profileId" | "automationEpoch" | "generation"
>;

const OwnerSelection = z.strictObject({
  profileId: z.uuid(),
  automationEpoch: z.int().nonnegative(),
  generation: z.int().positive(),
});

type SeriesProjection = { seriesId: string; receiptId: string };

/** The receipt grants library scope. A current owner selection can change its quality preference. */
export async function readLibraryAuthorityProfile(
  tx: Prisma.TransactionClient,
  input: {
    approvedProfileId: string;
    targets: readonly ProfileTarget[];
    kind: QualityGuideKind;
    projection?: SeriesProjection;
  },
  budget: PublicationAuthorityReadBudget,
  protect: () => never,
) {
  const currentProfileId = input.targets[0]?.profileId;
  if (
    currentProfileId == null ||
    input.targets.some((target) => target.profileId !== currentProfileId)
  )
    protect();
  const remapped = currentProfileId !== input.approvedProfileId;
  if (remapped) {
    const approved = await tx.qualityProfile.findUnique({
      where: { id: input.approvedProfileId },
      select: { replacedByProfileId: true },
    });
    budget.consume(approved === null ? 0 : 1);
    if (
      approved?.replacedByProfileId !== currentProfileId &&
      !(await matchesOwnerSelections(tx, input, currentProfileId, budget))
    )
      protect();
  }
  const profile = await tx.qualityProfile.findUniqueOrThrow({
    where: { id: currentProfileId },
    select: { id: true, version: true, replacedByProfileId: true, rules: true },
  });
  if (
    remapped &&
    (profile.replacedByProfileId !== null ||
      QualityRulesSchema.parse(profile.rules).managedGuide?.kind !== input.kind)
  )
    protect();
  return { id: profile.id, version: profile.version };
}

async function matchesOwnerSelections(
  tx: Prisma.TransactionClient,
  input: {
    targets: readonly ProfileTarget[];
    projection?: SeriesProjection;
  },
  profileId: string,
  budget: PublicationAuthorityReadBudget,
): Promise<boolean> {
  const { targets, projection } = input;
  const epoch = targets[0]?.automationEpoch;
  if (
    epoch === undefined ||
    epoch < 0 ||
    targets.some(
      (target) =>
        target.edition !== "default" || target.automationEpoch !== epoch,
    )
  )
    return false;
  // Intent generations order choices even when transactions share a timestamp.
  const choices = await tx.$queryRaw<
    { mediaId: string; actorId: string | null; payload: Prisma.JsonValue }[]
  >`SELECT DISTINCT ON ("mediaId") "mediaId", "actorId", "payload"
    FROM "ApplicationEvent"
    WHERE "mediaId" IN (${Prisma.join(targets.map((target) => target.mediaId))})
      AND "kind" = ${QUALITY_PROFILE_ASSIGNED}
      AND "payload"->'automationEpoch' = to_jsonb(${epoch}::integer)
    ORDER BY "mediaId", "payload"->'generation' DESC, "id"
    LIMIT ${budget.take}`;
  budget.consume(choices.length);
  const byMediaId = new Map(targets.map((target) => [target.mediaId, target]));
  for (const choice of choices) {
    const target = byMediaId.get(choice.mediaId);
    if (target === undefined || choice.actorId === null) return false;
    const selection = OwnerSelection.parse(choice.payload);
    if (
      selection.profileId !== profileId ||
      selection.generation > target.generation
    )
      return false;
    byMediaId.delete(choice.mediaId);
  }
  if (byMediaId.size === 0) return true;
  if (projection === undefined) return false;
  const projected = await tx.applicationEvent.findMany({
    where: {
      mediaId: { in: [...byMediaId.keys()] },
      kind: LIBRARY_SERIES_EPISODE_MONITORED,
      AND: [
        { payload: { path: ["receiptId"], equals: projection.receiptId } },
        { payload: { path: ["seriesId"], equals: projection.seriesId } },
        { payload: { path: ["recoveryEpoch"], equals: epoch } },
        { payload: { path: ["profileId"], equals: profileId } },
      ],
    },
    select: { mediaId: true, payload: true },
    take: Math.min(budget.take, byMediaId.size + 1),
  });
  budget.consume(projected.length);
  for (const event of projected) {
    const target =
      event.mediaId === null ? undefined : byMediaId.get(event.mediaId);
    if (target === undefined) return false;
    const { generation } = z
      .object({ generation: z.int().positive() })
      .parse(event.payload);
    if (generation > target.generation) return false;
    byMediaId.delete(target.mediaId);
  }
  return byMediaId.size === 0;
}
