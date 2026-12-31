/** Inputs the two pages and their loaders share, so both key one cache entry. */
import { COMPETITION_PAGE_SIZE } from "#src/lib/competitions/mine.ts";
import { PROTECTED_QUERY_OPTIONS } from "#src/lib/query/protected-query-options.ts";
import { REPORT_PAGE_SIZE } from "#src/lib/reports/mine.ts";

export const COMPETITION_STATES = ["active", "upcoming", "finished"] as const;

export function competitionMineInput(
  state: (typeof COMPETITION_STATES)[number],
) {
  return { state, limit: COMPETITION_PAGE_SIZE };
}

export const REPORT_MINE_INPUT = { limit: REPORT_PAGE_SIZE };

/** Access-bearing and paged: asked afresh on every mount. */
export const MINE_QUERY_OPTIONS = {
  ...PROTECTED_QUERY_OPTIONS,
  getNextPageParam: <Cursor>(page: { nextCursor: Cursor }) => page.nextCursor,
};
