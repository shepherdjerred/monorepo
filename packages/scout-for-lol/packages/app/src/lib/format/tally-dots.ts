/** A tally never draws more dots than this. */
export const TALLY_DOTS = 12;

/**
 * The dots under a record of games together: wins first, then losses. Past
 * `TALLY_DOTS` games the dots keep the win share, since the line beside them
 * has the counts.
 */
export function tallyDots(record: { games: number; wins: number }): {
  wins: number;
  losses: number;
} {
  if (record.games <= TALLY_DOTS) {
    return { wins: record.wins, losses: record.games - record.wins };
  }
  const wins = Math.round((record.wins / record.games) * TALLY_DOTS);
  return { wins, losses: TALLY_DOTS - wins };
}
