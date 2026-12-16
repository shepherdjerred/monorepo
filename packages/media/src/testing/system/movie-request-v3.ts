import { movieRequestEnvelope } from "#shared/movie-editions/lifecycle/request-envelope.ts";
import {
  MovieRequestV3Schema,
  type MovieRequestV3,
} from "#shared/movie-editions/commands.ts";
import type { MovieEditionContextV3 } from "#shared/movie-editions/view.ts";
import type { MovieEditionKey } from "#shared/movie-editions/registry.ts";

/**
 * The version-3 request body the retained v3 route accepts, built from the
 * context that route returned. The household client no longer sends these.
 */
export function movieRequestV3(
  context: MovieEditionContextV3,
  edition: MovieEditionKey,
  subtitleLanguages: string[],
  keepingPolicy?: "keep" | "temporary",
): MovieRequestV3 {
  return MovieRequestV3Schema.parse({
    schemaVersion: 3,
    ...movieRequestEnvelope(context, edition),
    options: {
      subtitleLanguages,
      ...(keepingPolicy === undefined ? {} : { keepingPolicy }),
    },
  });
}
