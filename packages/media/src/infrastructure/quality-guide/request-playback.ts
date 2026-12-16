import type { Prisma } from "#generated/prisma/client.ts";
import { QualityRulesSchema } from "#shared/api.ts";
import { isProgressiveQualityProfile } from "#domain/progressive-quality.ts";
import { requestPlayback } from "#domain/quality-guide/playback.ts";
import { playbackProperties } from "./legacy-probe.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";

/** Unmanaged installations retain their imported policy. */
export async function managedRequestPlayback(
  db: Pick<Prisma.TransactionClient, "applicationEvent">,
  profile: { rules: Prisma.JsonValue } | null,
  input: Parameters<typeof requestPlayback>[0],
  budget?: PublicationAuthorityReadBudget,
) {
  if (profile === null) return null;
  const rules = QualityRulesSchema.parse(profile.rules);
  if (!isProgressiveQualityProfile(rules)) return null;
  const { asset } = input;
  return requestPlayback({
    ...input,
    profile: rules.resolved,
    asset:
      asset === null
        ? null
        : { ...asset, properties: await playbackProperties(db, asset, budget) },
  });
}
