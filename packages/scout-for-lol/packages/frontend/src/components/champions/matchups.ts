import type { MetaRole } from "@scout-for-lol/data/meta/meta-serving.ts";
import type { MatchupPickerOption } from "@scout-for-lol/design-system/domain/profile/matchup-picker-model";
import { formatPercent } from "@scout-for-lol/design-system/domain/profile/win-rate-bar";
import { matchupHref } from "#src/components/champions/matchup/pages.ts";
import type { SnapshotChampion } from "#src/lib/champion-meta/snapshot-v2-schema.ts";

/**
 * "Does well against" and "Has a hard time against" for one role. Opponents
 * are ranked on the edge of their win-rate interval that is closer to even, so
 * a thin sample with a lucky rate does not top the list, and an opponent
 * appears only on the side its win rate is on.
 */

export type Opponent =
  SnapshotChampion["matchups"][number]["opponents"][number];

export type MatchupRow = {
  id: number;
  name: string;
  slug: string;
  winRate: number;
  games: number;
  lane: { aheadRate: number; games: number } | null;
  /** "Wins lane, loses the game" and its reverse, only when both clear 50%. */
  note: string | null;
};

export type MatchupsModel = {
  wellAgainst: MatchupRow[];
  hardAgainst: MatchupRow[];
};

/** Rows listed on each side in the collapsed summary. */
const SIDE_ROWS = 3;

function noteOf(opponent: Opponent): string | null {
  if (opponent.lane === undefined) return null;
  const game = opponent.winRate.value;
  const lane = opponent.lane.aheadRate.value;
  if (lane > 0.5 && game < 0.5) return "Wins lane, loses the game";
  return lane < 0.5 && game > 0.5 ? "Loses lane, wins the game" : null;
}

/** One opponent as a row: win rate and lane in percent, with the games behind each. */
export function matchupRow(opponent: Opponent): MatchupRow {
  return {
    id: opponent.id,
    name: opponent.name,
    slug: opponent.slug,
    winRate: opponent.winRate.value * 100,
    games: opponent.games,
    lane:
      opponent.lane === undefined
        ? null
        : {
            aheadRate: opponent.lane.aheadRate.value * 100,
            games: opponent.lane.games,
          },
    note: noteOf(opponent),
  };
}

export function matchupsModel(opponents: readonly Opponent[]): MatchupsModel {
  const wellAgainst = opponents
    .filter((opponent) => opponent.winRate.value > 0.5)
    .toSorted((a, b) => b.winRate.lower - a.winRate.lower)
    .slice(0, SIDE_ROWS)
    .map((opponent) => matchupRow(opponent));
  const hardAgainst = opponents
    .filter((opponent) => opponent.winRate.value < 0.5)
    .toSorted((a, b) => a.winRate.upper - b.winRate.upper)
    .slice(0, SIDE_ROWS)
    .map((opponent) => matchupRow(opponent));
  return { wellAgainst, hardAgainst };
}

/**
 * Every opponent in the role split across the two columns so the expanded
 * Matchups panel exposes every generated matchup page (including exact 50%
 * matchups on the favorable side).
 */
export function allMatchupsModel(
  opponents: readonly Opponent[],
): MatchupsModel {
  const wellAgainst = opponents
    .filter((opponent) => opponent.winRate.value >= 0.5)
    .toSorted(
      (a, b) =>
        b.winRate.lower - a.winRate.lower ||
        b.games - a.games ||
        a.name.localeCompare(b.name),
    )
    .map((opponent) => matchupRow(opponent));
  const hardAgainst = opponents
    .filter((opponent) => opponent.winRate.value < 0.5)
    .toSorted(
      (a, b) =>
        a.winRate.upper - b.winRate.upper ||
        b.games - a.games ||
        a.name.localeCompare(b.name),
    )
    .map((opponent) => matchupRow(opponent));
  return { wellAgainst, hardAgainst };
}

/** Every opponent with a matchup page in `role`, most played first, for the hero picker. */
export function pickerOpponents(
  champion: Pick<SnapshotChampion, "slug" | "matchups">,
  role: MetaRole,
): MatchupPickerOption[] {
  const opponents =
    champion.matchups.find((group) => group.role === role)?.opponents ?? [];
  return opponents
    .toSorted((a, b) => b.games - a.games || a.name.localeCompare(b.name))
    .map((opponent) => ({
      id: opponent.id,
      name: opponent.name,
      href: matchupHref(champion.slug, role, opponent.slug),
      detail: `${formatPercent(opponent.winRate.value * 100)} · ${opponent.games.toLocaleString("en-US")} games`,
    }));
}

/**
 * Whether the matchups block has a lane column at all: only when some row has a
 * lane figure. A champion file the beta serves before lane data reaches it has
 * none, and its block would show an "Ahead at 15" heading over empty cells.
 */
export function hasLaneColumn(
  sides: readonly { rows: readonly MatchupRow[] }[],
): boolean {
  return sides.some((side) => side.rows.some((row) => row.lane !== null));
}
