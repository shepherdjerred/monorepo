import { movieContentMeasurements } from "#filesystem/operations/movie-content.ts";
import { publicationDeadline, type PublicationContext } from "./invocation.ts";

export function movieContentMeasurementsForInvocation(
  context: PublicationContext,
  operationId: string,
) {
  const { assertActive } = publicationDeadline(
    context.execution,
    context.execution.expiresAtMs,
  );
  return movieContentMeasurements({
    roots: context.roots.movies,
    verifyPlexExclusion: context.verifyPlexExclusion,
    operationId,
    assertActive,
    checkpoint: async () => {
      assertActive();
      await context.checkpoint("content-proof-hashing");
      assertActive();
    },
  });
}
