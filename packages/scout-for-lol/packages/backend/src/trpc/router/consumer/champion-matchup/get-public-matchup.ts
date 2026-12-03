import type { Lane } from "@scout-for-lol/data";
import { META_ROLE_BY_LANE } from "@scout-for-lol/data/meta/meta-labels.ts";
import type { MetaBracket } from "@scout-for-lol/data/meta/meta-serving.ts";
import { lookupMatchup } from "#src/meta/meta-query.ts";
import type { MetaReader } from "#src/meta/meta-reader.ts";

/**
 * What the public champion meta says about one matchup, for the in-app Matchup
 * page's hero: the champion's win rate against the opponent in the lane, with
 * the games, patch, queue and rank bracket it rests on.
 *
 * `unavailable` when the published build holds no figure for the pair in that
 * lane (the build has none yet, the pair is not listed, or it has too few
 * games to report). The page then shows no public line, and no request fails:
 * the meta API's 404s and 503s are expected answers, and a browser would log
 * each as a console error.
 */
export type PublicMatchup =
  | { status: "unavailable" }
  | {
      status: "available";
      games: number;
      wins: number;
      /** The win rate and its likely range, as fractions of 1. */
      winRate: { value: number; lower: number; upper: number };
      context: { patch: string; queue: string; bracket: MetaBracket };
    };

/**
 * The matchup's figure from the same serving files the public meta API and the
 * public matchup pages read (`GET /api/meta/v1/matchups/:a/:b`), at the build's
 * default patch, queue and rank bracket. It reads files only, never the lake.
 */
export async function getPublicMatchup(
  reader: MetaReader,
  input: { championId: number; opponentChampionId: number; lane: Lane },
): Promise<PublicMatchup> {
  const role = META_ROLE_BY_LANE[input.lane];
  const found = await lookupMatchup(
    reader,
    input.championId,
    input.opponentChampionId,
    { role },
  );
  if (!found.ok) return { status: "unavailable" };
  const slice = found.value.slices.find(
    (candidate) => candidate.context.role === role,
  );
  if (slice === undefined) return { status: "unavailable" };
  return {
    status: "available",
    games: slice.games,
    wins: slice.wins,
    winRate: slice.winRate,
    context: {
      patch: found.value.context.patch,
      queue: found.value.context.queue,
      bracket: found.value.context.bracket,
    },
  };
}
