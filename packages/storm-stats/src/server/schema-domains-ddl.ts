import type { Database } from "bun:sqlite";
import { initializeTravelSchema } from "./schema-travel.ts";

const DOMAIN_SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS player_progression (
  player_uuid TEXT PRIMARY KEY REFERENCES players(uuid) ON DELETE CASCADE,
  captured_at TEXT NOT NULL,
  skill_xp_json TEXT NOT NULL DEFAULT '{}',
  primary_track TEXT,
  highest_storm_tier INTEGER NOT NULL DEFAULT 0,
  discord_linked INTEGER NOT NULL DEFAULT 0,
  pvp_opt_in INTEGER NOT NULL DEFAULT 0,
  quest_points INTEGER NOT NULL DEFAULT 0,
  quest_collections INTEGER NOT NULL DEFAULT 0,
  quest_reputations_json TEXT NOT NULL DEFAULT '{}',
  daily_bounties_completed INTEGER NOT NULL DEFAULT 0,
  weekly_bounties_completed INTEGER NOT NULL DEFAULT 0,
  spell_casts_total INTEGER NOT NULL DEFAULT 0,
  spells_unlocked INTEGER NOT NULL DEFAULT 0,
  spell_foci_count INTEGER NOT NULL DEFAULT 0,
  spell_cast_breakdown_json TEXT NOT NULL DEFAULT '{}',
  advancements_storm_count INTEGER NOT NULL DEFAULT 0,
  advancements_vanilla_count INTEGER NOT NULL DEFAULT 0,
  advancements_by_tab_json TEXT NOT NULL DEFAULT '{}',
  highest_mob_level_slain INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS player_rwf_detail (
  player_uuid TEXT PRIMARY KEY REFERENCES players(uuid) ON DELETE CASCADE,
  captured_at TEXT NOT NULL,
  assists INTEGER NOT NULL DEFAULT 0,
  suicides INTEGER NOT NULL DEFAULT 0,
  win_streak INTEGER NOT NULL DEFAULT 0,
  best_win_streak INTEGER NOT NULL DEFAULT 0,
  best_killstreak INTEGER NOT NULL DEFAULT 0,
  time_ms INTEGER NOT NULL DEFAULT 0,
  steaks INTEGER NOT NULL DEFAULT 0,
  arms INTEGER NOT NULL DEFAULT 0,
  defuses INTEGER NOT NULL DEFAULT 0,
  explosions INTEGER NOT NULL DEFAULT 0,
  damage_dealt REAL NOT NULL DEFAULT 0,
  shots_fired INTEGER NOT NULL DEFAULT 0,
  shots_hit INTEGER NOT NULL DEFAULT 0,
  kits_owned INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS player_rwf_kits (
  player_uuid TEXT NOT NULL REFERENCES players(uuid) ON DELETE CASCADE,
  kit TEXT NOT NULL,
  matches INTEGER NOT NULL DEFAULT 0,
  wins INTEGER NOT NULL DEFAULT 0,
  losses INTEGER NOT NULL DEFAULT 0,
  kills INTEGER NOT NULL DEFAULT 0,
  assists INTEGER NOT NULL DEFAULT 0,
  deaths INTEGER NOT NULL DEFAULT 0,
  best_streak INTEGER NOT NULL DEFAULT 0,
  time_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (player_uuid, kit)
);

CREATE TABLE IF NOT EXISTS player_bot_bonds (
  player_uuid TEXT NOT NULL REFERENCES players(uuid) ON DELETE CASCADE,
  personality_id TEXT NOT NULL,
  bot_name TEXT NOT NULL,
  level INTEGER NOT NULL DEFAULT 0,
  points INTEGER NOT NULL DEFAULT 0,
  matches_together INTEGER NOT NULL DEFAULT 0,
  wins_together INTEGER NOT NULL DEFAULT 0,
  matches_against INTEGER NOT NULL DEFAULT 0,
  clutch_saves INTEGER NOT NULL DEFAULT 0,
  co_objectives INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (player_uuid, personality_id)
);

CREATE TABLE IF NOT EXISTS player_arena_detail (
  player_uuid TEXT PRIMARY KEY REFERENCES players(uuid) ON DELETE CASCADE,
  captured_at TEXT NOT NULL,
  runs INTEGER NOT NULL DEFAULT 0,
  victories INTEGER NOT NULL DEFAULT 0,
  vaults_claimed INTEGER NOT NULL DEFAULT 0,
  favorite_class TEXT
);

CREATE TABLE IF NOT EXISTS player_survival_arena (
  player_uuid TEXT NOT NULL REFERENCES players(uuid) ON DELETE CASCADE,
  arena_id TEXT NOT NULL,
  runs INTEGER NOT NULL DEFAULT 0,
  xp INTEGER NOT NULL DEFAULT 0,
  best_event TEXT,
  PRIMARY KEY (player_uuid, arena_id)
);

CREATE TABLE IF NOT EXISTS player_vanilla_stats (
  player_uuid TEXT PRIMARY KEY REFERENCES players(uuid) ON DELETE CASCADE,
  captured_at TEXT NOT NULL,
  blocks_mined INTEGER NOT NULL DEFAULT 0,
  ores_mined INTEGER NOT NULL DEFAULT 0,
  blocks_placed INTEGER NOT NULL DEFAULT 0,
  items_crafted INTEGER NOT NULL DEFAULT 0,
  distance_walk_cm INTEGER NOT NULL DEFAULT 0,
  distance_sprint_cm INTEGER NOT NULL DEFAULT 0,
  distance_boat_cm INTEGER NOT NULL DEFAULT 0,
  distance_elytra_cm INTEGER NOT NULL DEFAULT 0,
  distance_horse_cm INTEGER NOT NULL DEFAULT 0,
  damage_dealt REAL NOT NULL DEFAULT 0,
  damage_taken REAL NOT NULL DEFAULT 0,
  damage_blocked REAL NOT NULL DEFAULT 0,
  time_since_death_ticks INTEGER NOT NULL DEFAULT 0,
  mob_kills_vanilla INTEGER NOT NULL DEFAULT 0,
  bosses_slain_json TEXT NOT NULL DEFAULT '{}',
  raids_won INTEGER NOT NULL DEFAULT 0,
  fish_caught INTEGER NOT NULL DEFAULT 0,
  animals_bred INTEGER NOT NULL DEFAULT 0,
  villager_trades INTEGER NOT NULL DEFAULT 0,
  chests_opened INTEGER NOT NULL DEFAULT 0,
  play_ticks INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS player_world_extras (
  player_uuid TEXT PRIMARY KEY REFERENCES players(uuid) ON DELETE CASCADE,
  captured_at TEXT NOT NULL,
  homes_count INTEGER NOT NULL DEFAULT 0,
  graves_created INTEGER NOT NULL DEFAULT 0,
  graves_recovered INTEGER NOT NULL DEFAULT 0,
  graves_expired INTEGER NOT NULL DEFAULT 0,
  deposit_banks_count INTEGER NOT NULL DEFAULT 0,
  chest_shops_owned INTEGER NOT NULL DEFAULT 0,
  market_parcels_owned INTEGER NOT NULL DEFAULT 0,
  stargate_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS player_resources (
  player_uuid TEXT PRIMARY KEY REFERENCES players(uuid) ON DELETE CASCADE,
  captured_at TEXT NOT NULL,
  food INTEGER NOT NULL DEFAULT 0,
  logs INTEGER NOT NULL DEFAULT 0,
  crafting_tables INTEGER NOT NULL DEFAULT 0,
  cobblestone INTEGER NOT NULL DEFAULT 0,
  stone_pickaxes INTEGER NOT NULL DEFAULT 0,
  coal INTEGER NOT NULL DEFAULT 0,
  iron INTEGER NOT NULL DEFAULT 0,
  iron_smelted INTEGER NOT NULL DEFAULT 0,
  iron_pickaxes INTEGER NOT NULL DEFAULT 0,
  diamonds INTEGER NOT NULL DEFAULT 0,
  bed_sleeps INTEGER NOT NULL DEFAULT 0,
  interactions INTEGER NOT NULL DEFAULT 0
);

-- tracked_since: earliest capturedAt of a snapshot carrying a non-null journey.
-- left_spawn_at: earliest reported Spawn Town departure. Both only move earlier.
CREATE TABLE IF NOT EXISTS player_journey (
  player_uuid TEXT PRIMARY KEY REFERENCES players(uuid) ON DELETE CASCADE,
  tracked_since TEXT NOT NULL,
  left_spawn_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_player_journey_tracked ON player_journey(tracked_since);

CREATE TABLE IF NOT EXISTS rwf_matches (
  match_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  occurred_at TEXT NOT NULL,
  map_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  winner_team TEXT,
  end_reason TEXT NOT NULL,
  humans_count INTEGER NOT NULL,
  bots_count INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rwf_matches_ended ON rwf_matches(ended_at DESC);

CREATE TABLE IF NOT EXISTS rwf_match_players (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id TEXT NOT NULL REFERENCES rwf_matches(match_id) ON DELETE CASCADE,
  player_uuid TEXT,
  player_name TEXT NOT NULL,
  team TEXT NOT NULL,
  kit TEXT,
  outcome TEXT NOT NULL,
  kills INTEGER NOT NULL,
  deaths INTEGER NOT NULL,
  assists INTEGER NOT NULL,
  damage_dealt REAL NOT NULL,
  damage_taken REAL NOT NULL,
  arms INTEGER NOT NULL,
  defuses INTEGER NOT NULL,
  explosions INTEGER NOT NULL,
  streaks_earned INTEGER NOT NULL,
  ability_uses INTEGER NOT NULL,
  shots_fired INTEGER NOT NULL,
  shots_hit INTEGER NOT NULL,
  steaks INTEGER NOT NULL,
  time_alive_ms INTEGER NOT NULL,
  credits_paid INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rwf_mp_match ON rwf_match_players(match_id);
CREATE INDEX IF NOT EXISTS idx_rwf_mp_player ON rwf_match_players(player_uuid);

CREATE TABLE IF NOT EXISTS rwf_map_stats (
  map_id TEXT PRIMARY KEY,
  matches INTEGER NOT NULL,
  red_wins INTEGER NOT NULL,
  blue_wins INTEGER NOT NULL,
  draws INTEGER NOT NULL,
  avg_duration_ms INTEGER NOT NULL,
  total_kills INTEGER NOT NULL,
  total_arms INTEGER NOT NULL,
  total_defuses INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rwf_bots (
  personality_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  matches INTEGER NOT NULL,
  wins INTEGER NOT NULL,
  kills INTEGER NOT NULL,
  deaths INTEGER NOT NULL,
  plants INTEGER NOT NULL,
  defuses INTEGER NOT NULL,
  mu REAL NOT NULL,
  sigma REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS arena_runs (
  run_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL UNIQUE,
  occurred_at TEXT NOT NULL,
  arena_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  waves_cleared INTEGER NOT NULL,
  victory INTEGER NOT NULL,
  ominous_tier INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_arena_runs_ended ON arena_runs(ended_at DESC);

CREATE TABLE IF NOT EXISTS arena_run_players (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES arena_runs(run_id) ON DELETE CASCADE,
  player_uuid TEXT NOT NULL,
  player_name TEXT NOT NULL,
  arena_class TEXT,
  kills INTEGER NOT NULL,
  deaths INTEGER NOT NULL,
  crystals_earned INTEGER NOT NULL,
  vaults_claimed INTEGER NOT NULL,
  survival_xp INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_arena_rp_run ON arena_run_players(run_id);
CREATE INDEX IF NOT EXISTS idx_arena_rp_player ON arena_run_players(player_uuid);

CREATE TABLE IF NOT EXISTS shard_events (
  event_id TEXT PRIMARY KEY,
  occurred_at TEXT NOT NULL,
  player_uuid TEXT NOT NULL,
  player_name TEXT NOT NULL,
  item_material TEXT NOT NULL,
  from_tier INTEGER NOT NULL,
  to_tier INTEGER NOT NULL,
  outcome TEXT NOT NULL,
  shards_spent INTEGER NOT NULL,
  world TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_shard_occurred ON shard_events(occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_shard_player ON shard_events(player_uuid, occurred_at DESC);

CREATE TABLE IF NOT EXISTS advancement_events (
  event_id TEXT PRIMARY KEY,
  occurred_at TEXT NOT NULL,
  player_uuid TEXT NOT NULL,
  player_name TEXT NOT NULL,
  advancement_key TEXT NOT NULL,
  namespace TEXT NOT NULL,
  tab TEXT NOT NULL,
  title TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_adv_occurred ON advancement_events(occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_adv_player ON advancement_events(player_uuid, occurred_at DESC);

CREATE TABLE IF NOT EXISTS economy_daily_flows (
  day TEXT NOT NULL,
  reason TEXT NOT NULL,
  inflows INTEGER NOT NULL,
  outflows INTEGER NOT NULL,
  net INTEGER NOT NULL,
  PRIMARY KEY (day, reason)
);

CREATE TABLE IF NOT EXISTS shop_market_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  captured_at TEXT NOT NULL,
  window_days INTEGER NOT NULL DEFAULT 30,
  active_chest_shops INTEGER NOT NULL DEFAULT 0,
  total_trades INTEGER NOT NULL DEFAULT 0,
  total_volume INTEGER NOT NULL DEFAULT 0,
  top_items_json TEXT NOT NULL DEFAULT '[]',
  top_merchants_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS shop_merchants (
  uuid TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  shops_count INTEGER NOT NULL DEFAULT 0,
  trades INTEGER NOT NULL DEFAULT 0,
  revenue INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS towns_directory (
  name TEXT PRIMARY KEY,
  members INTEGER NOT NULL,
  claims INTEGER NOT NULL,
  kind TEXT NOT NULL,
  governor_level INTEGER NOT NULL DEFAULT 0,
  treasury INTEGER NOT NULL DEFAULT 0,
  created_at TEXT,
  owner_name TEXT,
  home_world TEXT,
  home_x INTEGER,
  home_z INTEGER,
  active_leases INTEGER NOT NULL DEFAULT 0,
  stargates INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS creative_plots (
  plot_x INTEGER NOT NULL,
  plot_z INTEGER NOT NULL,
  owner_uuid TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  name TEXT,
  description TEXT,
  biome TEXT,
  world_x INTEGER NOT NULL,
  world_z INTEGER NOT NULL,
  avg_rating REAL,
  rating_count INTEGER NOT NULL DEFAULT 0,
  trusted_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (plot_x, plot_z)
);

CREATE INDEX IF NOT EXISTS idx_creative_plots_owner ON creative_plots(owner_uuid);

CREATE TABLE IF NOT EXISTS stargate_networks (
  name TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  owner_name TEXT,
  town_name TEXT,
  gate_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS seasonal_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  captured_at TEXT NOT NULL,
  time_zone TEXT NOT NULL,
  active_events_json TEXT NOT NULL DEFAULT '[]',
  upcoming_events_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS server_health_samples (
  captured_at TEXT PRIMARY KEY,
  tps_1m REAL NOT NULL,
  tps_5m REAL NOT NULL,
  tps_15m REAL NOT NULL,
  mspt_avg REAL NOT NULL,
  mspt_p95 REAL NOT NULL,
  mspt_max REAL NOT NULL,
  heap_used_mb INTEGER NOT NULL,
  heap_max_mb INTEGER NOT NULL,
  loaded_chunks INTEGER NOT NULL,
  entities INTEGER NOT NULL,
  online_players INTEGER NOT NULL,
  active_bots INTEGER NOT NULL,
  active_rwf_matches INTEGER NOT NULL,
  active_arena_runs INTEGER NOT NULL,
  windmill_raining INTEGER NOT NULL,
  windmill_thundering INTEGER NOT NULL,
  moon_phase INTEGER NOT NULL,
  worlds_json TEXT NOT NULL DEFAULT '[]', simulation_level INTEGER, simulation_distance INTEGER, monster_cap INTEGER, animal_cap INTEGER
);

CREATE INDEX IF NOT EXISTS idx_health_captured ON server_health_samples(captured_at DESC);
`;

/**
 * The plugin leaves a plot's biome unset until the owner picks one, so
 * `creative_plots.biome` must accept NULL. SQLite cannot relax NOT NULL in
 * place; rebuild the table and keep its rows.
 */
function setAsideCreativePlotsWithRequiredBiome(db: Database): boolean {
  const biome = db
    .query<{ name: string; notnull: number }, []>(
      "PRAGMA table_info(creative_plots)",
    )
    .all()
    .find((column) => column.name === "biome");
  if (biome === undefined || biome.notnull === 0) {
    return false;
  }
  db.run("DROP INDEX IF EXISTS idx_creative_plots_owner;");
  db.run("ALTER TABLE creative_plots RENAME TO creative_plots_biome_notnull;");
  return true;
}

export function initializeDomainSchema(db: Database): void {
  db.transaction(() => {
    const rebuilt = setAsideCreativePlotsWithRequiredBiome(db);
    db.run(DOMAIN_SCHEMA_DDL);
    if (rebuilt) {
      db.run(
        `INSERT INTO creative_plots
           SELECT plot_x, plot_z, owner_uuid, owner_name, name, description,
                  biome, world_x, world_z, avg_rating, rating_count, trusted_count
           FROM creative_plots_biome_notnull;`,
      );
      db.run("DROP TABLE creative_plots_biome_notnull;");
    }
    initializeTravelSchema(db);
  })();
}
