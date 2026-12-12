import type { Database } from "bun:sqlite";
import { z } from "zod";
import {
  OnlinePlayerSummarySchema,
  type OnlinePlayerSummary,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  TownKindSchema,
  TownSummarySnapshotSchema,
  type TownSummarySnapshot,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import { purgeCitizensNpcRows } from "./hygiene.ts";
import { initializeDomainSchema } from "./schema-domains-ddl.ts";

const OnlinePlayersArraySchema = z.array(OnlinePlayerSummarySchema);
const TownsArraySchema = z.array(TownSummarySnapshotSchema);
const NumberRecordSchema = z.record(z.string(), z.number().int().min(0));
const RawJsonArraySchema = z.array(z.unknown());
const RawTownLooseSchema = z.looseObject({
  name: z.string().min(1).max(80),
  members: z.number().int().min(0),
  claims: z.number().int().min(0),
  kind: z.unknown(),
});

function normalizeTownEntry(raw: unknown): TownSummarySnapshot | null {
  const exact = TownSummarySnapshotSchema.safeParse(raw);
  if (exact.success) {
    return exact.data;
  }
  const loose = RawTownLooseSchema.safeParse(raw);
  if (!loose.success) {
    return null;
  }
  const rawKind = loose.data.kind === "player" ? "town" : loose.data.kind;
  const kindParsed = TownKindSchema.safeParse(rawKind);
  if (!kindParsed.success) {
    return null;
  }
  return {
    name: loose.data.name,
    members: loose.data.members,
    claims: loose.data.claims,
    kind: kindParsed.data,
    governorLevel: 0,
    treasury: 0,
    createdAt: null,
    ownerName: null,
    homeWorld: null,
    homeX: null,
    homeZ: null,
    activeLeases: 0,
    stargates: 0,
  };
}

function normalizeTownEntries(parsed: unknown): TownSummarySnapshot[] {
  const arr = RawJsonArraySchema.safeParse(parsed);
  if (!arr.success) {
    return TownsArraySchema.parse(parsed);
  }
  const out: TownSummarySnapshot[] = [];
  for (const item of arr.data) {
    const normalized = normalizeTownEntry(item);
    if (normalized !== null) {
      out.push(normalized);
    }
  }
  return out;
}

export function parseOnlinePlayersJson(raw: string): OnlinePlayerSummary[] {
  const parsed: unknown = JSON.parse(raw);
  return OnlinePlayersArraySchema.parse(parsed);
}

export function parseTownsJson(raw: string): TownSummarySnapshot[] {
  const parsed: unknown = JSON.parse(raw);
  return normalizeTownEntries(parsed);
}

export function parseNumberRecordJson(raw: string): Record<string, number> {
  const parsed: unknown = JSON.parse(raw);
  return NumberRecordSchema.parse(parsed);
}

export type PlayerRow = {
  readonly uuid: string;
  readonly name: string;
  readonly name_lower: string;
  readonly nickname: string | null;
  readonly first_seen_at: string;
  readonly last_seen_at: string;
  readonly platform: "java" | "bedrock";
  readonly client_version: string;
  readonly primary_group: string;
  readonly connected_ms: number;
  readonly active_ms: number;
  readonly sessions_count: number;
  readonly longest_session_ms: number;
  readonly ping_min_ms: number | null;
  readonly ping_sum_ms: number;
  readonly ping_count: number;
  readonly ping_max_ms: number | null;
  readonly pvp_kills: number;
  readonly pvp_deaths: number;
  readonly mob_kills: number;
  readonly mob_deaths: number;
  readonly env_deaths: number;
  readonly last_country_code: string | null;
  readonly last_country_name: string | null;
  readonly last_join_address: string | null;
  readonly bounces_count: number;
  readonly skin_texture_hash: string | null;
};

export type SessionRow = {
  readonly session_id: string;
  readonly player_uuid: string;
  readonly player_name: string;
  readonly started_at: string;
  readonly ended_at: string | null;
  readonly ongoing: number;
  readonly connected_ms: number;
  readonly active_ms: number;
  readonly interval_connected_ms: number;
  readonly interval_active_ms: number;
  readonly ended_connected_ms: number | null;
  readonly ended_active_ms: number | null;
  readonly platform: "java" | "bedrock";
  readonly client_version: string;
  readonly client_brand: string | null;
  readonly join_address: string | null;
  readonly country_code: string | null;
  readonly country_name: string | null;
  readonly ping_min_ms: number | null;
  readonly ping_avg_ms: number | null;
  readonly ping_max_ms: number | null;
  readonly interval_ping_sum_ms: number;
  readonly interval_ping_count: number;
  readonly end_reason: string | null;
  readonly pvp_kills: number;
  readonly mob_kills: number;
  readonly deaths: number;
};

export type PlayerGameplayRow = {
  readonly player_uuid: string;
  readonly player_name: string;
  readonly captured_at: string;
  readonly crystals: number;
  readonly rwf_credits: number;
  readonly town_name: string | null;
  readonly town_kind: string | null;
  readonly town_role: string | null;
  readonly town_claims: number;
  readonly power_level: number;
  readonly top_skill: string | null;
  readonly top_skill_level: number;
  readonly skills_json: string;
  readonly tracks_json: string;
  readonly quests_completed: number;
  readonly arena_waves_json: string;
  readonly rwf_matches: number;
  readonly rwf_wins: number;
  readonly rwf_losses: number;
  readonly rwf_kills: number;
  readonly rwf_deaths: number;
};

export type ServerStateRow = {
  readonly id: number;
  readonly server_name: string;
  readonly last_ingest_at: string | null;
  readonly snapshot_captured_at: string | null;
  readonly max_players: number;
  readonly online_players_json: string;
  readonly peak_online_all_time: number;
  readonly peak_online_at: string | null;
  readonly towns_json: string;
  readonly health_json: string | null;
  readonly economy_json: string | null;
  readonly domain_captured_at: string | null;
};

const SCHEMA_DDL = `
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

CREATE TABLE IF NOT EXISTS processed_events (
  event_id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS players (
  uuid TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  name_lower TEXT NOT NULL,
  nickname TEXT,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  platform TEXT NOT NULL DEFAULT 'java',
  client_version TEXT NOT NULL DEFAULT 'unknown',
  primary_group TEXT NOT NULL DEFAULT 'default',
  connected_ms INTEGER NOT NULL DEFAULT 0,
  active_ms INTEGER NOT NULL DEFAULT 0,
  sessions_count INTEGER NOT NULL DEFAULT 0,
  longest_session_ms INTEGER NOT NULL DEFAULT 0,
  ping_min_ms INTEGER,
  ping_sum_ms INTEGER NOT NULL DEFAULT 0,
  ping_count INTEGER NOT NULL DEFAULT 0,
  ping_max_ms INTEGER,
  pvp_kills INTEGER NOT NULL DEFAULT 0,
  pvp_deaths INTEGER NOT NULL DEFAULT 0,
  mob_kills INTEGER NOT NULL DEFAULT 0,
  mob_deaths INTEGER NOT NULL DEFAULT 0,
  env_deaths INTEGER NOT NULL DEFAULT 0,
  last_country_code TEXT,
  last_country_name TEXT,
  last_join_address TEXT,
  bounces_count INTEGER NOT NULL DEFAULT 0,
  skin_texture_hash TEXT
);

CREATE INDEX IF NOT EXISTS idx_players_name_lower ON players(name_lower);
CREATE INDEX IF NOT EXISTS idx_players_last_seen ON players(last_seen_at DESC);
CREATE INDEX IF NOT EXISTS idx_players_first_seen ON players(first_seen_at ASC);
CREATE INDEX IF NOT EXISTS idx_players_active_ms ON players(active_ms DESC);

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  player_uuid TEXT NOT NULL REFERENCES players(uuid) ON DELETE CASCADE,
  player_name TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  ongoing INTEGER NOT NULL DEFAULT 1,
  connected_ms INTEGER NOT NULL DEFAULT 0,
  active_ms INTEGER NOT NULL DEFAULT 0,
  interval_connected_ms INTEGER NOT NULL DEFAULT 0,
  interval_active_ms INTEGER NOT NULL DEFAULT 0,
  ended_connected_ms INTEGER,
  ended_active_ms INTEGER,
  platform TEXT NOT NULL DEFAULT 'java',
  client_version TEXT NOT NULL DEFAULT 'unknown',
  client_brand TEXT,
  join_address TEXT,
  country_code TEXT,
  country_name TEXT,
  ping_min_ms INTEGER,
  ping_avg_ms INTEGER,
  ping_max_ms INTEGER,
  interval_ping_sum_ms INTEGER NOT NULL DEFAULT 0,
  interval_ping_count INTEGER NOT NULL DEFAULT 0,
  end_reason TEXT,
  pvp_kills INTEGER NOT NULL DEFAULT 0,
  mob_kills INTEGER NOT NULL DEFAULT 0,
  deaths INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_sessions_player ON sessions(player_uuid, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_started ON sessions(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_ended ON sessions(ended_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_join_address ON sessions(join_address);
CREATE INDEX IF NOT EXISTS idx_sessions_country ON sessions(country_code);

CREATE TABLE IF NOT EXISTS session_intervals (
  event_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  player_uuid TEXT NOT NULL REFERENCES players(uuid) ON DELETE CASCADE,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  pacific_day TEXT NOT NULL,
  pacific_dow INTEGER NOT NULL,
  pacific_hour INTEGER NOT NULL,
  world TEXT NOT NULL,
  mode TEXT NOT NULL,
  connected_ms INTEGER NOT NULL,
  active_ms INTEGER NOT NULL,
  ping_ms INTEGER
);

CREATE INDEX IF NOT EXISTS idx_intervals_day ON session_intervals(pacific_day);
CREATE INDEX IF NOT EXISTS idx_intervals_player_day ON session_intervals(player_uuid, pacific_day);
CREATE INDEX IF NOT EXISTS idx_intervals_started ON session_intervals(started_at);
CREATE INDEX IF NOT EXISTS idx_intervals_session ON session_intervals(session_id);
CREATE INDEX IF NOT EXISTS idx_intervals_dow_hour ON session_intervals(pacific_dow, pacific_hour);

CREATE TABLE IF NOT EXISTS combat_events (
  event_id TEXT PRIMARY KEY,
  occurred_at TEXT NOT NULL,
  session_id TEXT,
  combat_kind TEXT NOT NULL,
  killer_uuid TEXT,
  killer_name TEXT,
  victim_uuid TEXT,
  victim_name TEXT,
  mob_type TEXT,
  weapon TEXT NOT NULL,
  world TEXT NOT NULL,
  mob_level INTEGER
);

CREATE INDEX IF NOT EXISTS idx_combat_occurred ON combat_events(occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_combat_killer ON combat_events(killer_uuid);
CREATE INDEX IF NOT EXISTS idx_combat_victim ON combat_events(victim_uuid);
CREATE INDEX IF NOT EXISTS idx_combat_kind ON combat_events(combat_kind);

CREATE TABLE IF NOT EXISTS connection_bounces (
  event_id TEXT PRIMARY KEY,
  occurred_at TEXT NOT NULL,
  player_uuid TEXT,
  player_name TEXT NOT NULL,
  category TEXT NOT NULL,
  reason TEXT NOT NULL,
  join_address TEXT
);

CREATE INDEX IF NOT EXISTS idx_bounces_occurred ON connection_bounces(occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_bounces_player ON connection_bounces(player_uuid);
CREATE INDEX IF NOT EXISTS idx_bounces_category ON connection_bounces(category);

CREATE TABLE IF NOT EXISTS player_gameplay (
  player_uuid TEXT PRIMARY KEY REFERENCES players(uuid) ON DELETE CASCADE,
  player_name TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  crystals INTEGER NOT NULL DEFAULT 0,
  rwf_credits INTEGER NOT NULL DEFAULT 0,
  town_name TEXT,
  town_kind TEXT,
  town_role TEXT,
  town_claims INTEGER NOT NULL DEFAULT 0,
  power_level INTEGER NOT NULL DEFAULT 0,
  top_skill TEXT,
  top_skill_level INTEGER NOT NULL DEFAULT 0,
  skills_json TEXT NOT NULL DEFAULT '{}',
  tracks_json TEXT NOT NULL DEFAULT '{}',
  quests_completed INTEGER NOT NULL DEFAULT 0,
  arena_waves_json TEXT NOT NULL DEFAULT '{}',
  rwf_matches INTEGER NOT NULL DEFAULT 0,
  rwf_wins INTEGER NOT NULL DEFAULT 0,
  rwf_losses INTEGER NOT NULL DEFAULT 0,
  rwf_kills INTEGER NOT NULL DEFAULT 0,
  rwf_deaths INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_gameplay_power ON player_gameplay(power_level DESC);
CREATE INDEX IF NOT EXISTS idx_gameplay_town ON player_gameplay(town_name);

CREATE TABLE IF NOT EXISTS server_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  server_name TEXT NOT NULL DEFAULT 'The Storm',
  last_ingest_at TEXT,
  snapshot_captured_at TEXT,
  max_players INTEGER NOT NULL DEFAULT 64,
  online_players_json TEXT NOT NULL DEFAULT '[]',
  peak_online_all_time INTEGER NOT NULL DEFAULT 0,
  peak_online_at TEXT,
  towns_json TEXT NOT NULL DEFAULT '[]',
  health_json TEXT,
  economy_json TEXT,
  domain_captured_at TEXT
);

INSERT OR IGNORE INTO server_state (
  id, server_name, max_players, online_players_json, peak_online_all_time, towns_json
) VALUES (1, 'The Storm', 64, '[]', 0, '[]');

-- Mojang skin PNGs, fetched once per texture hash on first request and served
-- same-origin by the head route (hashes are content-addressed, never change).
CREATE TABLE IF NOT EXISTS skin_textures (
  hash TEXT PRIMARY KEY,
  png BLOB NOT NULL,
  fetched_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS online_peaks (
  pacific_day TEXT PRIMARY KEY,
  peak_online INTEGER NOT NULL DEFAULT 0
);
`;

function columnNamesFor(db: Database, table: string): Set<string> {
  const cols = db
    .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
    .all();
  return new Set(cols.map((col) => col.name));
}

function migratePlayerGameplayColumns(db: Database): void {
  const names = columnNamesFor(db, "player_gameplay");

  if (names.has("coins") && !names.has("crystals")) {
    db.run(
      "DROP INDEX IF EXISTS idx_gameplay_coins; ALTER TABLE player_gameplay RENAME COLUMN coins TO crystals;",
    );
  }
  if (!names.has("rwf_credits")) {
    db.run(
      "ALTER TABLE player_gameplay ADD COLUMN rwf_credits INTEGER NOT NULL DEFAULT 0;",
    );
  }
  if (!names.has("town_kind")) {
    db.run("ALTER TABLE player_gameplay ADD COLUMN town_kind TEXT;");
  }
  db.run(
    "UPDATE player_gameplay SET town_role = 'assistant' WHERE town_role = 'officer';",
  );
  db.run(
    "CREATE INDEX IF NOT EXISTS idx_gameplay_crystals ON player_gameplay(crystals DESC);",
  );
}

function migrateV3Columns(db: Database): void {
  if (!columnNamesFor(db, "players").has("skin_texture_hash")) {
    db.run("ALTER TABLE players ADD COLUMN skin_texture_hash TEXT;");
  }
  const combatCols = columnNamesFor(db, "combat_events");
  if (!combatCols.has("mob_level")) {
    db.run("ALTER TABLE combat_events ADD COLUMN mob_level INTEGER;");
  }

  const stateCols = columnNamesFor(db, "server_state");
  if (!stateCols.has("health_json")) {
    db.run("ALTER TABLE server_state ADD COLUMN health_json TEXT;");
  }
  if (!stateCols.has("economy_json")) {
    db.run("ALTER TABLE server_state ADD COLUMN economy_json TEXT;");
  }
  if (!stateCols.has("domain_captured_at")) {
    db.run("ALTER TABLE server_state ADD COLUMN domain_captured_at TEXT;");
  }
}

function scrubLegacyServerStateTowns(db: Database): void {
  const row = db
    .query<{ towns_json: string }, []>(
      "SELECT towns_json FROM server_state WHERE id = 1",
    )
    .get();
  if (row === null) {
    return;
  }
  try {
    const rawParsed: unknown = JSON.parse(row.towns_json);
    const normalized = normalizeTownEntries(rawParsed);
    const serialized = JSON.stringify(normalized);
    if (serialized !== row.towns_json) {
      db.query("UPDATE server_state SET towns_json = ? WHERE id = 1").run(
        serialized,
      );
    }
    const dirCount =
      db
        .query<{ c: number }, []>("SELECT COUNT(*) AS c FROM towns_directory")
        .get()?.c ?? 0;
    if (dirCount === 0 && normalized.length > 0) {
      const insert = db.query(
        `INSERT OR REPLACE INTO towns_directory (
          name, members, claims, kind, governor_level, treasury,
          created_at, owner_name, home_world, home_x, home_z,
          active_leases, stargates
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const t of normalized) {
        insert.run(
          t.name,
          t.members,
          t.claims,
          t.kind,
          t.governorLevel,
          t.treasury,
          t.createdAt,
          t.ownerName,
          t.homeWorld,
          t.homeX,
          t.homeZ,
          t.activeLeases,
          t.stargates,
        );
      }
    }
  } catch {
    db.query("UPDATE server_state SET towns_json = '[]' WHERE id = 1").run();
  }
}

import { initializeModerationSchema } from "./schema-moderation.ts";

export function initializeSchema(db: Database): void {
  db.run(SCHEMA_DDL);
  initializeModerationSchema(db);
  initializeDomainSchema(db);
  migratePlayerGameplayColumns(db);
  migrateV3Columns(db);
  scrubLegacyServerStateTowns(db);
  purgeCitizensNpcRows(db);
}
