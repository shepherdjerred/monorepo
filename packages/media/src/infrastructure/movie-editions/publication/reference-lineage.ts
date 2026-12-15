import type { Prisma } from "#generated/prisma/client.ts";
import type { MoviePublicationAssetV2 } from "#shared/movie-editions/publication-v2.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { assertPublicationSnapshotSuccessor } from "#infrastructure/publication-proof/authority.ts";
import { compensationSubtitleLineage } from "#infrastructure/native-compensation/subtitle-lineage.ts";

export async function finalizeMoviePublicationReference<
  TReference extends Record<string, unknown>,
>(
  tx: Prisma.TransactionClient,
  input: {
    baseline: MoviePublicationAssetV2;
    current: MoviePublicationAssetV2;
    reference: TReference;
  },
  budget: PublicationAuthorityReadBudget,
) {
  assertPublicationSnapshotSuccessor(
    { ...input.baseline, subtitles: input.current.subtitles },
    input.current,
  );
  const lineage = await compensationSubtitleLineage(
    tx,
    {
      baseline: input.baseline,
      current: input.current,
      libraryKind: "movies",
    },
    budget,
  );
  return {
    ...input.reference,
    ...(lineage.lineage === undefined
      ? {}
      : { subtitleLineage: lineage.lineage }),
  };
}
