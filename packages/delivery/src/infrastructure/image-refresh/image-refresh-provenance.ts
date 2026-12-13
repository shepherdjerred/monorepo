import type { Prisma } from "#generated/prisma/client.ts";

type BuildWithIntent = Prisma.BuildGetPayload<{
  include: { imageRefreshIntent: true };
}>;

/** Only a settled intent can confer refresh provenance on its verified output. */
export function settledRefreshSource(
  build: BuildWithIntent,
): string | undefined {
  const intent = build.imageRefreshIntent;
  return intent?.state === "succeeded" &&
    build.sourceKind === "image-refresh" &&
    build.status === "verified" &&
    build.repositoryId !== null &&
    build.pipelineNumber !== null &&
    intent.jobUid !== null &&
    intent.attestedPodUid !== null &&
    intent.sourceRevision === build.sourceRevision &&
    intent.sourcePipelineNumber === build.pipelineNumber
    ? intent.sourceCiUrl
    : undefined;
}
