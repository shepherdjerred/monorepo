import type { LeaguePuuid } from "@scout-for-lol/data";

const MAX_PLAYERS_PER_ROW = 5;

/**
 * Split tracked players into balanced rows, guaranteeing no row ever exceeds
 * MAX_PLAYERS_PER_ROW. A guild-scoped match report has at most ten distinct
 * tracked participants (one per player in the match), yielding one row up to
 * five players and two balanced rows for six to ten. Deriving the row count
 * from the cap keeps every row bounded even for larger custom fixtures.
 */
export function splitSquad<T>(players: readonly T[]): T[][] {
  if (players.length <= MAX_PLAYERS_PER_ROW) {
    return [[...players]];
  }

  const rowCount = Math.ceil(players.length / MAX_PLAYERS_PER_ROW);
  const perRow = Math.ceil(players.length / rowCount);
  const rows: T[][] = [];
  for (let start = 0; start < players.length; start += perRow) {
    rows.push(players.slice(start, start + perRow));
  }
  return rows;
}

type PuuidCarrier = {
  readonly playerConfig: {
    readonly league: {
      readonly leagueAccount: { readonly puuid: LeaguePuuid };
    };
  };
};

export function playerPuuid(player: PuuidCarrier): LeaguePuuid {
  return player.playerConfig.league.leagueAccount.puuid;
}

export function squadGroupKey(players: readonly PuuidCarrier[]): string {
  return players.map((player) => playerPuuid(player)).join("|");
}
