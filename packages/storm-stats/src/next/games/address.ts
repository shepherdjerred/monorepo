/** The Games page's address, with the query parameters that old links carry. */
import { useLocation, useRouter } from "@tanstack/react-router";
import { reportCaughtBrowserError } from "@shepherdjerred/errors-config/browser";
import {
  boardSearch,
  minigamesSearch,
  type MinigamesQuery,
} from "@shepherdjerred/storm-stats/shared/minigames.ts";
import { gamesSections } from "./sections.ts";

export type GamesSectionId = (typeof gamesSections)[number]["id"];

/** An old link names a board but no section; this is the one it meant. */
function sectionFor(query: MinigamesQuery): GamesSectionId | null {
  if (query.board === "rwf") return "search-and-destroy";
  if (query.board === "arena") return "colosseum";
  if (query.board === "survival")
    return query.group === "rustworks" ? "rustworks" : "settlement";
  return query.matchPage === undefined ? null : "matches";
}

export function useGamesAddress() {
  const hash = useLocation({ select: (location) => location.hash });
  const search = useLocation({ select: (location) => location.searchStr });
  const { query, match } = minigamesSearch(search);
  const named = gamesSections.find(({ id }) => id === hash)?.id;
  return { section: named ?? sectionFor(query), query, match };
}

export function gamesHref(
  section: GamesSectionId | null,
  query: MinigamesQuery = {},
  match: string | null = null,
): string {
  const params = boardSearch(query, match);
  return `/games${params === "" ? "" : `?${params}`}${section === null ? "" : `#${section}`}`;
}

export const matchHref = (matchId: string) => gamesHref("matches", {}, matchId);

/** An API address with the parameters it takes. */
export function apiAddress(path: string, query: MinigamesQuery): string {
  const params = boardSearch(query);
  return params === "" ? path : `${path}?${params}`;
}

/** Goes to another view of the same page without losing the reader's place. */
export function useShow(): (href: string) => void {
  const router = useRouter();
  return (href) => {
    Promise.resolve(router.navigate({ href, resetScroll: false })).catch(
      reportCaughtBrowserError,
    );
  };
}
