import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import type { GuildMatchRow } from "#src/reports/duckdb/community/community-lake.ts";
import type { MatchOwner } from "#src/trpc/router/consumer/match-owner.ts";
import { isStandardRiftGame } from "#src/reports/lanes/standard-rift.ts";

export type CommunityPlayer = {
  id: number;
  alias: string;
  accounts: {
    id: number;
    puuid: LeaguePuuid;
    riotGameName: string | null;
    riotTagLine: string | null;
    region: string;
  }[];
};

/** The Prisma `select` that yields a {@link CommunityPlayer}. */
export const COMMUNITY_PLAYER_SELECT = {
  id: true,
  alias: true,
  accounts: {
    select: {
      id: true,
      puuid: true,
      riotGameName: true,
      riotTagLine: true,
      region: true,
    },
  },
} as const;

export type Match = { id: string; at: number; rows: GuildMatchRow[] };

export function groupMatches(rows: GuildMatchRow[]): Match[] {
  const byId = new Map<string, GuildMatchRow[]>();
  for (const row of rows) {
    const match = byId.get(row.match_id) ?? [];
    match.push(row);
    byId.set(row.match_id, match);
  }
  return [...byId]
    .map(([id, participants]) => ({
      id,
      at: participants[0]?.game_creation_ms ?? 0,
      rows: participants,
    }))
    .toSorted((a, b) => b.at - a.at || b.id.localeCompare(a.id));
}

export function isStandardFiveVsFive(match: Match): boolean {
  if (
    match.rows.length !== 10 ||
    match.rows[0] === undefined ||
    !isStandardRiftGame(match.rows[0])
  )
    return false;
  const teams = new Map<number, number>();
  for (const row of match.rows)
    teams.set(row.team_id, (teams.get(row.team_id) ?? 0) + 1);
  return teams.size === 2 && [...teams.values()].every((size) => size === 5);
}

type Relation = {
  playerId: number;
  key: string;
  guildPlayerId: number | null;
  name: string;
  games: number;
  wins: number;
  lastMatchId: string;
  lastMatchMs: number;
};

function byPlayer(left: Relation, right: Relation) {
  return (
    left.playerId - right.playerId ||
    Number(right.guildPlayerId !== null) -
      Number(left.guildPlayerId !== null) ||
    right.games - left.games ||
    right.lastMatchMs - left.lastMatchMs
  );
}

function addRelation(options: {
  target: Map<string, Relation>;
  playerId: number;
  /** Who the other participant is: a guild player, or a Riot PUUID. */
  key: string;
  other: GuildMatchRow;
  otherPlayer: CommunityPlayer | undefined;
  win: boolean;
  match: Match;
}) {
  const { target, playerId, key, other, otherPlayer, win, match } = options;
  const mapKey = `${playerId.toString()}:${key}`;
  const current = target.get(mapKey);
  if (current === undefined) {
    target.set(mapKey, {
      playerId,
      key,
      guildPlayerId: otherPlayer?.id ?? null,
      name:
        otherPlayer?.alias ??
        `${other.riot_id_game_name ?? "Unknown"}#${other.riot_id_tagline}`,
      games: 1,
      wins: win ? 1 : 0,
      lastMatchId: match.id,
      lastMatchMs: match.at,
    });
  } else {
    current.games++;
    if (win) current.wins++;
  }
}

type Pair = {
  firstId: number;
  secondId: number;
  games: number;
  wins: number;
  lastMatchId: string;
  lastMatchMs: number;
};

function pairKey(firstId: number, secondId: number): string {
  return `${firstId.toString()}:${secondId.toString()}`;
}

type OwnedRow = { row: GuildMatchRow; player: CommunityPlayer };

function addPair(
  pairs: Map<string, Pair>,
  left: OwnedRow,
  right: OwnedRow,
  match: Match,
) {
  if (
    left.row.team_id !== right.row.team_id ||
    left.player.id === right.player.id
  )
    return;
  const firstId = Math.min(left.player.id, right.player.id);
  const secondId = Math.max(left.player.id, right.player.id);
  const key = pairKey(firstId, secondId);
  const current = pairs.get(key);
  if (current === undefined) {
    pairs.set(key, {
      firstId,
      secondId,
      games: 1,
      wins: left.row.win ? 1 : 0,
      lastMatchId: match.id,
      lastMatchMs: match.at,
    });
  } else {
    current.games++;
    if (left.row.win) current.wins++;
  }
}

function addPairs(
  pairs: Map<string, Pair>,
  guildRows: OwnedRow[],
  match: Match,
) {
  for (let first = 0; first < guildRows.length; first++) {
    for (let second = first + 1; second < guildRows.length; second++) {
      const left = guildRows[first];
      const right = guildRows[second];
      if (left === undefined || right === undefined) continue;
      addPair(pairs, left, right, match);
    }
  }
}

type InsightsState = {
  together: Map<string, Relation>;
  pairs: Map<string, Pair>;
  coverage: Map<
    string,
    { playerId: number; role: string; champion: string; games: number }
  >;
};

function addCoverage(state: InsightsState, owned: OwnedRow) {
  const role = owned.row.team_position.toUpperCase();
  if (!["TOP", "JUNGLE", "MIDDLE", "BOTTOM", "UTILITY"].includes(role)) return;
  const key = `${owned.player.id.toString()}:${role}:${owned.row.champion_name}`;
  const current = state.coverage.get(key) ?? {
    playerId: owned.player.id,
    role,
    champion: owned.row.champion_name,
    games: 0,
  };
  current.games++;
  state.coverage.set(key, current);
}

function addRelationships(
  state: InsightsState,
  owned: OwnedRow,
  match: Match,
  playerByPuuid: Map<string, CommunityPlayer>,
) {
  const seenTogether = new Set<string>();
  for (const other of match.rows) {
    // A bot or an unresolved player is nobody to be teammates with.
    if (other.puuid === null) continue;
    const otherPlayer = playerByPuuid.get(other.puuid);
    if (other.puuid === owned.row.puuid || otherPlayer?.id === owned.player.id)
      continue;
    const key =
      otherPlayer === undefined
        ? `puuid:${other.puuid}`
        : `player:${otherPlayer.id.toString()}`;
    if (other.team_id !== owned.row.team_id || seenTogether.has(key)) continue;
    addRelation({
      target: state.together,
      playerId: owned.player.id,
      key,
      other,
      otherPlayer,
      win: owned.row.win,
      match,
    });
    seenTogether.add(key);
  }
}

function processMatch(
  state: InsightsState,
  match: Match,
  playerByPuuid: Map<string, CommunityPlayer>,
) {
  const guildRows = match.rows.flatMap((row) => {
    const player =
      row.puuid === null ? undefined : playerByPuuid.get(row.puuid);
    return player === undefined ? [] : [{ row, player }];
  });
  const uniqueGuildRows = [
    ...new Map(
      guildRows.map((entry) => [entry.player.id, entry] as const),
    ).values(),
  ];
  addPairs(state.pairs, uniqueGuildRows, match);
  for (const owned of uniqueGuildRows) {
    addRelationships(state, owned, match, playerByPuuid);
  }
  for (const owned of guildRows) addCoverage(state, owned);
}

/**
 * Who plays with whom and who plays what, over the group's standard five
 * versus five games.
 */
export function buildCommunityInsights(options: {
  players: CommunityPlayer[];
  rows: GuildMatchRow[];
}) {
  const playerByPuuid = new Map(
    options.players.flatMap((player) =>
      player.accounts.map((account) => [account.puuid, player] as const),
    ),
  );
  const matches = groupMatches(options.rows).filter((match) =>
    isStandardFiveVsFive(match),
  );
  const state: InsightsState = {
    together: new Map(),
    pairs: new Map(),
    coverage: new Map(),
  };
  for (const match of matches) {
    processMatch(state, match, playerByPuuid);
  }
  return {
    recentlyPlayedWith: [...state.together.values()].toSorted(byPlayer),
    pairs: [...state.pairs.values()].toSorted(
      (left, right) => right.games - left.games || left.firstId - right.firstId,
    ),
    coverage: [...state.coverage.values()].toSorted(
      (left, right) =>
        left.playerId - right.playerId ||
        left.role.localeCompare(right.role) ||
        right.games - left.games,
    ),
  };
}

/** The guild player owning each PUUID, and each selected player's row. */
export function ownersByPuuid(
  players: readonly MatchOwner[],
): Map<string, number> {
  return new Map<string, number>(
    players.flatMap((player) =>
      player.accounts.map((account) => [account.puuid, player.id] as const),
    ),
  );
}

export function selectedRows(
  match: Match,
  ownerByPuuid: Map<string, number>,
  selected: Set<number>,
): Map<number, GuildMatchRow> {
  const rowByPlayer = new Map<number, GuildMatchRow>();
  for (const row of match.rows) {
    const owner = row.puuid === null ? undefined : ownerByPuuid.get(row.puuid);
    if (owner !== undefined && selected.has(owner)) rowByPlayer.set(owner, row);
  }
  return rowByPlayer;
}
