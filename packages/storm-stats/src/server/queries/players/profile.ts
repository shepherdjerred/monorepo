/**
 * One player's page, a tab at a time. None of these reads a connection column;
 * staff records come only from the staff listener's own routes.
 */
import type { Database } from "bun:sqlite";
import type {
  OnlinePlayerSummary,
  ViewerRole,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import type {
  PlayerPageCompare,
  PlayerPageFighting,
  PlayerPageGames,
  PlayerPageHeader,
  PlayerPageOverview,
  PlayerPagePerks,
  PlayerPageProgress,
  PlayerPageSurvival,
  PlayerPageTrade,
  Ranked,
} from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import { topPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import {
  loadAllPlayerActivityScores,
  loadServerState,
  parsePlayerHomeKind,
} from "@shepherdjerred/storm-stats/server/player-activity.ts";
import type {
  PlayerGameplayRow,
  PlayerRow,
} from "@shepherdjerred/storm-stats/server/schema.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import { buildPlayerCalendar365d } from "@shepherdjerred/storm-stats/server/queries/activity.ts";
import {
  buildPlayerEconomyCard,
  buildPlayerMinigamesCard,
  buildPlayerProgressionCard,
  buildPlayerVanillaStats,
} from "@shepherdjerred/storm-stats/server/queries/player-domains.ts";
import {
  buildPlayerCombatSummary,
  toGameplayCard,
} from "@shepherdjerred/storm-stats/server/queries/players.ts";
import {
  buildModeShares,
  buildWorldShares,
} from "@shepherdjerred/storm-stats/server/queries/shares.ts";
import { visibleTo } from "./directory.ts";
import { records } from "./records.ts";

/** Each half of the `OR` has an index. Newest visitor first for a shared name. */
export const SUBJECT_SQL = `SELECT * FROM players AS p
  WHERE p.uuid = ?1 OR p.name_lower = ?1
  ORDER BY (SELECT MAX(s.started_at) FROM sessions AS s
             WHERE s.player_uuid = p.uuid) DESC`;

/**
 * Whose page an address names, or null. An account without a known name has no
 * page; someone who stopped playing long ago still does.
 */
export function findSubject(
  db: Database,
  idOrName: string,
  viewer: ViewerRole,
): PlayerRow | null {
  const rows = db
    .query<PlayerRow, [string]>(SUBJECT_SQL)
    .all(idOrName.trim().toLowerCase());
  return visibleTo(viewer, rows)[0] ?? null;
}

export const LAST_PLAYED_SQL = `SELECT MAX(COALESCE(ended_at, started_at)) AS at
  FROM sessions WHERE player_uuid = ?1 AND ${sinceStatsStart("started_at")}`;

function lastPlayedAt(db: Database, uuid: string): string | null {
  return (
    db.query<{ at: string | null }, [string]>(LAST_PLAYED_SQL).get(uuid)?.at ??
    null
  );
}

function gameplayCard(db: Database, uuid: string) {
  return toGameplayCard(
    db
      .query<PlayerGameplayRow, [string]>(
        "SELECT * FROM player_gameplay WHERE player_uuid = ?",
      )
      .get(uuid),
  );
}

function presence(entry: OnlinePlayerSummary | undefined) {
  if (entry === undefined)
    return { online: false, afk: false, world: null, mode: null };
  return {
    online: true,
    afk: entry.afk,
    world: entry.world,
    mode: entry.mode,
  };
}

function homeOf(
  card: ReturnType<typeof gameplayCard>,
): PlayerPageHeader["home"] {
  const kind = parsePlayerHomeKind(card?.townKind ?? null);
  return kind === null || card === null
    ? null
    : {
        kind,
        name: card.townName,
        role: card.townRole,
        claims: card.townClaims,
      };
}

export function queryPageHeader(
  db: Database,
  player: PlayerRow,
  now: Date,
): PlayerPageHeader {
  const nowIso = now.toISOString();
  const online = loadServerState(db, nowIso).onlineByUuid.get(player.uuid);
  const gameplay = gameplayCard(db, player.uuid);
  const progression = buildPlayerProgressionCard(db, player.uuid);
  return {
    generatedAt: nowIso,
    uuid: player.uuid,
    name: player.name,
    skinHash: player.skin_texture_hash,
    nickname: player.nickname,
    ...presence(online),
    firstSeenAt: player.first_seen_at,
    lastSeenAt: online === undefined ? lastPlayedAt(db, player.uuid) : nowIso,
    group:
      loadAllPlayerActivityScores(db, nowIso).get(player.uuid)?.activityGroup ??
      null,
    rank: player.primary_group,
    platform: player.platform,
    clientVersion: player.client_version,
    home: homeOf(gameplay),
    stormTier: progression?.highestStormTier ?? 0,
    discordLinked: progression?.discordLinked ?? false,
  };
}

type Scored = { uuid: string; name: string };

/** Every account above `?1`, best first, for a place among current players. */
const ABOVE_SQL = {
  activeMs: `SELECT uuid, name FROM players WHERE active_ms > ?1
    ORDER BY active_ms DESC`,
  blocksMined: `SELECT p.uuid, p.name FROM player_vanilla_stats AS v
    JOIN players AS p ON p.uuid = v.player_uuid
    WHERE v.blocks_mined > ?1 ORDER BY v.blocks_mined DESC`,
  mobsSlain: `SELECT uuid, name FROM players WHERE mob_kills > ?1
    ORDER BY mob_kills DESC`,
  stormAdvancements: `SELECT p.uuid, p.name FROM player_progression AS r
    JOIN players AS p ON p.uuid = r.player_uuid
    WHERE r.advancements_storm_count > ?1
    ORDER BY r.advancements_storm_count DESC`,
} as const;

function ranked(
  db: Database,
  player: PlayerRow,
  metric: keyof typeof ABOVE_SQL,
  value: number,
): Ranked {
  // Someone who no longer plays holds no place, and neither does a zero.
  if (value <= 0 || topPlayers(db, [player], 1).length === 0)
    return { value, place: null };
  const above = db.query<Scored, [number]>(ABOVE_SQL[metric]).all(value);
  return { value, place: topPlayers(db, above, above.length).length + 1 };
}

/** Days from the first one they played to today. */
function playedDays(db: Database, uuid: string, now: Date) {
  const days = buildPlayerCalendar365d(
    db,
    uuid,
    toPacificDay(now.toISOString()),
  );
  const first = days.findIndex((day) => day.sessions > 0);
  return first === -1
    ? []
    : days.slice(first).map(({ day, activeHours }) => ({
        day,
        hours: activeHours,
      }));
}

const played = (share: { activeHours: number }) => share.activeHours > 0;

export function queryPageOverview(
  db: Database,
  player: PlayerRow,
  now: Date,
): PlayerPageOverview {
  const vanilla = buildPlayerVanillaStats(db, player.uuid);
  const progression = buildPlayerProgressionCard(db, player.uuid);
  const days = playedDays(db, player.uuid, now);
  return {
    activeMs: ranked(db, player, "activeMs", player.active_ms),
    blocksMined:
      vanilla === null
        ? null
        : ranked(db, player, "blocksMined", vanilla.blocksMined),
    mobsSlain: ranked(db, player, "mobsSlain", player.mob_kills),
    stormAdvancements:
      progression === null
        ? null
        : ranked(
            db,
            player,
            "stormAdvancements",
            progression.advancementsStormCount,
          ),
    days,
    records: records(db, player.uuid, days),
    worlds: buildWorldShares(db, player.uuid)
      .filter((share) => played(share))
      .map(({ world, label, activeHours }) => ({
        key: world,
        label,
        hours: activeHours,
      })),
    modes: buildModeShares(db, player.uuid)
      .filter((share) => played(share))
      .map(({ mode, label, activeHours }) => ({
        key: mode,
        label,
        hours: activeHours,
      })),
    sessions: player.sessions_count,
    meanSessionMs: meanSession(player),
    awayMs: Math.max(0, player.connected_ms - player.active_ms),
    pingAvgMs: meanPing(player),
  };
}

function meanSession(player: PlayerRow): number {
  return player.sessions_count > 0
    ? Math.round(player.connected_ms / player.sessions_count)
    : 0;
}

function meanPing(player: PlayerRow): number | null {
  return player.ping_count > 0
    ? Math.round(player.ping_sum_ms / player.ping_count)
    : null;
}

export function queryPagePerks(
  db: Database,
  player: PlayerRow,
): PlayerPagePerks {
  const gameplay = gameplayCard(db, player.uuid);
  const progression = buildPlayerProgressionCard(db, player.uuid);
  return {
    gameplay:
      gameplay === null
        ? null
        : {
            powerLevel: gameplay.powerLevel,
            skills: gameplay.skills,
            tracks: gameplay.tracks,
          },
    progression:
      progression === null
        ? null
        : {
            skillXp: progression.skillXp,
            primaryTrack: progression.primaryTrack,
          },
  };
}

export function queryPageProgress(
  db: Database,
  player: PlayerRow,
): PlayerPageProgress {
  return {
    questsCompleted: gameplayCard(db, player.uuid)?.questsCompleted ?? null,
    progression: buildPlayerProgressionCard(db, player.uuid),
  };
}

export function queryPageSurvival(
  db: Database,
  player: PlayerRow,
): PlayerPageSurvival {
  const { gravesCreated, gravesRecovered, gravesExpired } =
    buildPlayerEconomyCard(db, player.uuid);
  return {
    vanilla: buildPlayerVanillaStats(db, player.uuid),
    graves: { gravesCreated, gravesRecovered, gravesExpired },
  };
}

export function queryPageFighting(
  db: Database,
  player: PlayerRow,
): PlayerPageFighting {
  const progression = buildPlayerProgressionCard(db, player.uuid);
  const combat = buildPlayerCombatSummary(
    db,
    player,
    progression?.highestMobLevelSlain ?? 0,
  );
  return {
    combat: {
      ...combat,
      // Only a mob kill says where it happened; every other fight is a
      // player's death, and where someone died is never theirs alone.
      recentCombat: combat.recentCombat.map((row) => ({
        ...row,
        world: row.combatKind === "pve_kill" ? row.world : null,
      })),
    },
  };
}

export function queryPageTrade(
  db: Database,
  player: PlayerRow,
): PlayerPageTrade {
  const gameplay = gameplayCard(db, player.uuid);
  return {
    wallet:
      gameplay === null
        ? null
        : { crystals: gameplay.crystals, rwfCredits: gameplay.rwfCredits },
    economy: buildPlayerEconomyCard(db, player.uuid),
  };
}

export function queryPageGames(
  db: Database,
  player: PlayerRow,
): PlayerPageGames {
  const card = gameplayCard(db, player.uuid);
  return {
    record:
      card === null
        ? null
        : {
            rwfMatches: card.rwfMatches,
            rwfWins: card.rwfWins,
            rwfLosses: card.rwfLosses,
            rwfKills: card.rwfKills,
            rwfDeaths: card.rwfDeaths,
            arenaBestWaves: card.arenaBestWaves,
          },
    minigames: buildPlayerMinigamesCard(db, player.uuid),
  };
}

export function queryPageCompare(
  db: Database,
  player: PlayerRow,
  now: Date,
): PlayerPageCompare {
  const nowIso = now.toISOString();
  const online = loadServerState(db, nowIso).onlineByUuid.has(player.uuid);
  const gameplay = gameplayCard(db, player.uuid);
  return {
    uuid: player.uuid,
    name: player.name,
    firstSeenAt: player.first_seen_at,
    lastSeenAt: online ? nowIso : lastPlayedAt(db, player.uuid),
    online,
    activeMs: player.active_ms,
    sessions: player.sessions_count,
    longestSessionMs: player.longest_session_ms,
    meanSessionMs: meanSession(player),
    pingAvgMs: meanPing(player),
    pvpKills: player.pvp_kills,
    pvpDeaths: player.pvp_deaths,
    mobKills: player.mob_kills,
    powerLevel: gameplay?.powerLevel ?? null,
    crystals: gameplay?.crystals ?? null,
    questsCompleted: gameplay?.questsCompleted ?? null,
    rwfWins: gameplay?.rwfWins ?? null,
  };
}
