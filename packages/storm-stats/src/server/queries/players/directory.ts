import type { Database } from "bun:sqlite";
import {
  PlatformSchema,
  type ViewerRole,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import type {
  DirectoryEntry,
  DirectoryQuery,
  PlayerDirectoryResponse,
  PlayerDirectorySummary,
  RecentSessionsResponse,
} from "@shepherdjerred/storm-stats/shared/next/players-directory.ts";
import { knownPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { isCitizensNpcUuid } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { playedSinceRecordsBegan } from "@shepherdjerred/storm-stats/server/next/rules/records-began.ts";
import { namedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import {
  sinceStatsStart,
  STATS_START_AT,
} from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import {
  loadAllPlayerActivityScores,
  loadServerState,
  parsePlayerHomeKind,
} from "@shepherdjerred/storm-stats/server/player-activity.ts";
import { DAY_MS } from "@shepherdjerred/storm-stats/server/time.ts";
import { recentSessionSummaries } from "./session-summaries.ts";
import { withoutPlace } from "./visits.ts";

const NEWEST_COUNT = 5;
const SESSION_COUNT = 20;
/** More than shown, so dropping unnamed players still leaves a full list. */
const SESSIONS_READ = 100;

type Row = {
  readonly uuid: string;
  readonly name: string;
  readonly nickname: string | null;
  readonly skin_texture_hash: string | null;
  readonly platform: string;
  readonly active_ms: number;
  readonly connected_ms: number;
  readonly sessions_count: number;
  readonly first_seen_at: string;
  readonly last_played_at: string;
  readonly pvp_kills: number;
  readonly pvp_deaths: number;
  readonly crystals: number | null;
  readonly power_level: number | null;
  readonly rwf_wins: number | null;
  readonly town_name: string | null;
  readonly town_kind: string | null;
  readonly quest_points: number | null;
  readonly unlocks: number | null;
  readonly blocks_mined: number | null;
  readonly last_country_code?: string | null;
  readonly last_country_name?: string | null;
  readonly last_join_address?: string | null;
  readonly bounces_count?: number;
};

/**
 * Every account that has played since records began, with what a row shows.
 * The connection columns are read only for staff.
 */
export function directorySql(viewer: ViewerRole): string {
  const staff =
    viewer === "staff"
      ? `, p.last_country_code, p.last_country_name, p.last_join_address,
         p.bounces_count`
      : "";
  return `SELECT p.uuid, p.name, p.nickname, p.skin_texture_hash, p.platform,
      p.active_ms, p.connected_ms, p.sessions_count, p.first_seen_at,
      p.pvp_kills, p.pvp_deaths,
      g.crystals, g.power_level, g.rwf_wins, g.town_name, g.town_kind,
      r.quest_points,
      r.advancements_storm_count + r.advancements_vanilla_count AS unlocks,
      v.blocks_mined,
      (SELECT MAX(COALESCE(s.ended_at, s.started_at)) FROM sessions AS s
        WHERE s.player_uuid = p.uuid AND ${sinceStatsStart("s.started_at")}
      ) AS last_played_at${staff}
    FROM players AS p
    LEFT JOIN player_gameplay AS g ON g.player_uuid = p.uuid
    LEFT JOIN player_progression AS r ON r.player_uuid = p.uuid
    LEFT JOIN player_vanilla_stats AS v ON v.player_uuid = p.uuid
    WHERE ${playedSinceRecordsBegan("p.uuid")}`;
}

/**
 * The named people a viewer may see. Staff can still inspect the accounts left
 * out of audience numbers.
 */
export function visibleTo<T extends { uuid: string; name: string }>(
  viewer: ViewerRole,
  rows: readonly T[],
): T[] {
  return viewer === "staff"
    ? rows.filter(
        ({ uuid, name }) =>
          !isCitizensNpcUuid(uuid) && knownPlayerName(name, uuid) !== null,
      )
    : namedPlayers(rows);
}

function listedRows(db: Database, viewer: ViewerRole): Row[] {
  return visibleTo(viewer, db.query<Row, []>(directorySql(viewer)).all());
}

function toEntry(
  row: Row,
  online: boolean,
  nowIso: string,
  viewer: ViewerRole,
): DirectoryEntry {
  const kind = parsePlayerHomeKind(row.town_kind);
  const entry: DirectoryEntry = {
    uuid: row.uuid,
    name: row.name,
    skinHash: row.skin_texture_hash,
    nickname: row.nickname,
    platform: PlatformSchema.parse(row.platform),
    online,
    activeMs: row.active_ms,
    connectedMs: row.connected_ms,
    sessions: row.sessions_count,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: online ? nowIso : row.last_played_at,
    activity: null,
    home: kind === null ? null : { kind, name: row.town_name },
    powerLevel: row.power_level,
    crystals: row.crystals,
    rwfWins: row.rwf_wins,
    questPoints: row.quest_points,
    unlocks: row.unlocks,
    blocksMined: row.blocks_mined,
    pvpKills: row.pvp_kills,
    pvpDeaths: row.pvp_deaths,
  };
  if (viewer !== "staff") return entry;
  return {
    ...entry,
    staff: {
      countryCode: row.last_country_code ?? null,
      countryName: row.last_country_name ?? null,
      lastJoinAddress: row.last_join_address ?? null,
      bouncesCount: row.bounces_count ?? 0,
    },
  };
}

function matches(entry: DirectoryEntry, query: DirectoryQuery): boolean {
  if (query.group !== null && entry.activity?.group !== query.group)
    return false;
  if (query.platform !== null && entry.platform !== query.platform)
    return false;
  if (query.online && !entry.online) return false;
  const town = entry.home?.name?.toLowerCase() ?? "";
  if (query.town !== "" && town !== query.town.toLowerCase()) return false;
  const wanted = query.q.toLowerCase();
  return (
    wanted === "" ||
    [entry.name, entry.nickname ?? "", entry.uuid, town].some((text) =>
      text.toLowerCase().includes(wanted),
    )
  );
}

type NumericSort = Exclude<DirectoryQuery["sort"], "name">;

const SORT_VALUES: Readonly<
  Record<NumericSort, (entry: DirectoryEntry) => number>
> = {
  activePlaytime: (entry) => entry.activeMs,
  connectedPlaytime: (entry) => entry.connectedMs,
  sessions: (entry) => entry.sessions,
  lastSeen: (entry) => Date.parse(entry.lastSeenAt),
  firstSeen: (entry) => Date.parse(entry.firstSeenAt),
  activityIndex: (entry) => entry.activity?.index ?? 0,
  crystals: (entry) => entry.crystals ?? -1,
  powerLevel: (entry) => entry.powerLevel ?? -1,
  pvpKills: (entry) => entry.pvpKills,
  advancements: (entry) => entry.unlocks ?? -1,
  rwfWins: (entry) => entry.rwfWins ?? -1,
  questPoints: (entry) => entry.questPoints ?? -1,
  blocksMined: (entry) => entry.blocksMined ?? -1,
};

function byName(left: DirectoryEntry, right: DirectoryEntry): number {
  return left.name.localeCompare(right.name, "en", { sensitivity: "base" });
}

/** Ties are settled by name, A to Z, whichever way the list runs. */
function compare({
  sort,
  dir,
}: DirectoryQuery): (left: DirectoryEntry, right: DirectoryEntry) => number {
  const sign = dir === "asc" ? 1 : -1;
  if (sort === "name") return (left, right) => sign * byName(left, right);
  const value = SORT_VALUES[sort];
  return (left, right) =>
    sign * (value(left) - value(right)) || byName(left, right);
}

export function queryPlayerDirectory(
  db: Database,
  query: DirectoryQuery,
  viewer: ViewerRole,
  now: Date,
): PlayerDirectoryResponse {
  const nowIso = now.toISOString();
  const { onlineByUuid } = loadServerState(db, nowIso);
  const scores =
    query.group !== null || query.sort === "activityIndex"
      ? loadAllPlayerActivityScores(db, nowIso)
      : null;
  const entries = listedRows(db, viewer).map((row) => {
    const entry = toEntry(row, onlineByUuid.has(row.uuid), nowIso, viewer);
    const score = scores?.get(row.uuid);
    return score === undefined
      ? entry
      : {
          ...entry,
          activity: {
            index: score.activityIndex,
            group: score.activityGroup,
          },
        };
  });
  const found = entries
    .filter((entry) => matches(entry, query))
    .toSorted(compare(query));
  const pages = Math.max(1, Math.ceil(found.length / query.pageSize));
  const page = Math.min(query.page, pages);
  const start = (page - 1) * query.pageSize;
  return {
    generatedAt: nowIso,
    items: found.slice(start, start + query.pageSize),
    total: found.length,
    page,
    pageSize: query.pageSize,
  };
}

/** Accounts with a session that started or ended since `?1`. */
export const PLAYED_SINCE_SQL = `SELECT player_uuid AS uuid FROM sessions
  WHERE started_at >= ?1 OR ended_at >= ?1`;

export function queryPlayerDirectorySummary(
  db: Database,
  now: Date,
): PlayerDirectorySummary {
  const nowIso = now.toISOString();
  const { row: state, onlinePlayers } = loadServerState(db, nowIso);
  const listed = listedRows(db, "public");
  const dayAgo = new Date(now.getTime() - DAY_MS).toISOString();
  const weekAgo = new Date(now.getTime() - 7 * DAY_MS).toISOString();
  const recent = new Set(
    db
      .query<{ uuid: string }, [string]>(PLAYED_SINCE_SQL)
      .all(dayAgo)
      .map(({ uuid }) => uuid),
  );
  const online = namedPlayers(onlinePlayers);
  for (const { uuid } of online) recent.add(uuid);
  const skins = new Map(listed.map((row) => [row.uuid, row.skin_texture_hash]));
  return {
    generatedAt: nowIso,
    players: listed.length,
    newThisWeek: listed.filter((row) => row.first_seen_at >= weekAgo).length,
    playedLastDay: listed.filter(({ uuid }) => recent.has(uuid)).length,
    peakOnline: state.peak_online_all_time,
    maxPlayers: state.max_players,
    online: online.map((player) => ({
      uuid: player.uuid,
      name: player.name,
      skinHash: skins.get(player.uuid) ?? null,
      afk: player.afk,
      sessionStartedAt: player.sessionStartedAt,
    })),
    newest: listed
      .toSorted((left, right) =>
        right.first_seen_at.localeCompare(left.first_seen_at),
      )
      .slice(0, NEWEST_COUNT)
      .map((row) => ({
        uuid: row.uuid,
        name: row.name,
        skinHash: row.skin_texture_hash,
        firstSeenAt: row.first_seen_at,
      })),
  };
}

/** The current Overview's visits, without the unnamed or where they were. */
export function queryRecentSessions(
  db: Database,
  now: Date,
): RecentSessionsResponse {
  const nowIso = now.toISOString();
  const { onlineByUuid } = loadServerState(db, nowIso);
  const rows = recentSessionSummaries(
    db,
    onlineByUuid,
    undefined,
    SESSIONS_READ,
  )
    .filter((session) => session.startedAt >= STATS_START_AT)
    .map((session) => ({
      session,
      uuid: session.playerUuid,
      name: session.playerName,
    }));
  return {
    generatedAt: nowIso,
    sessions: namedPlayers(rows)
      .slice(0, SESSION_COUNT)
      .map(({ session }) => withoutPlace(session)),
  };
}
