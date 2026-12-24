import { MediaError } from "#application/errors.ts";
import type { MediaRequest } from "#generated/prisma/client.ts";
import type { CreateRequest } from "#shared/contract.ts";

type PreviousRequest = Pick<MediaRequest, "active" | "newEpisodesFrom">;

/** Asking again keeps the first day, so episodes since then stay requested. */
function newEpisodesFrom(previous: PreviousRequest | null, now: Date): Date {
  return previous?.active === true && previous.newEpisodesFrom !== null
    ? previous.newEpisodesFrom
    : new Date(now.toISOString().slice(0, 10));
}

/** Which episodes a request covers. */
export function requestExpansionOptions(
  input: CreateRequest,
  kind: "movie" | "series" | "season" | "episode",
  previous: PreviousRequest | null,
  now: Date,
) {
  if (kind !== "series" && input.includeFutureEpisodes === true)
    throw new MediaError(
      "invalid_request_scope",
      "Future episodes require a series",
      422,
    );
  const includeFutureEpisodes =
    input.includeFutureEpisodes ?? kind === "series";
  if (!includeFutureEpisodes && input.onlyNewEpisodes === true)
    throw new MediaError(
      "invalid_request_scope",
      "Only new episodes requires a series and its future episodes",
      422,
    );
  return {
    subtitleLanguages: input.subtitleLanguages,
    includeSpecials: input.includeSpecials,
    includeFutureEpisodes,
    newEpisodesFrom:
      input.onlyNewEpisodes === true ? newEpisodesFrom(previous, now) : null,
  };
}
