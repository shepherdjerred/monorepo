import type { Database } from "bun:sqlite";

/**
 * Detail tables, filled by `details/ingest.ts` and `details/daily.ts`.
 *
 * - The two `daily_*` tables hold a row for a Pacific day only when the values
 *   changed. A missing day means "same as the row before it", once tracking has
 *   begun (`stats_collection_coverage`).
 * - A table with rows about a player must be listed in
 *   `details/player-reset.ts`, so `/reset` removes them.
 */
export function initializeDetailSchema(db: Database): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS player_resets (
      player_uuid TEXT PRIMARY KEY,
      reset_at TEXT NOT NULL,
      -- 0 when the reset arrived while Stats cleared only its detail tables.
      cleared_all INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS town_details (
      town_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      claim_limit INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_town_details_name ON town_details(name);
    CREATE TABLE IF NOT EXISTS town_members (
      player_uuid TEXT PRIMARY KEY,
      player_name TEXT NOT NULL,
      town_id TEXT NOT NULL,
      role TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_town_members_town ON town_members(town_id);
    CREATE TABLE IF NOT EXISTS town_land (
      town_id TEXT NOT NULL,
      world TEXT NOT NULL,
      chunks_json TEXT NOT NULL,
      PRIMARY KEY (town_id, world)
    );
    CREATE TABLE IF NOT EXISTS nations (
      nation_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      lead_town_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS nation_towns (
      town_id TEXT PRIMARY KEY,
      nation_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS town_days (
      town_id TEXT NOT NULL,
      day TEXT NOT NULL,
      claims INTEGER NOT NULL,
      joins INTEGER,
      PRIMARY KEY (town_id, day)
    );
    CREATE INDEX IF NOT EXISTS idx_town_days_day ON town_days(day);
    CREATE TABLE IF NOT EXISTS town_visits (
      town_id TEXT NOT NULL,
      week_start TEXT NOT NULL,
      visitors INTEGER NOT NULL,
      PRIMARY KEY (town_id, week_start)
    );
    CREATE INDEX IF NOT EXISTS idx_town_visits_week ON town_visits(week_start);
    CREATE TABLE IF NOT EXISTS shared_play_optins (
      player_uuid TEXT PRIMARY KEY
    );

    CREATE TABLE IF NOT EXISTS daily_skill_levels (
      player_uuid TEXT NOT NULL,
      day TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      values_json TEXT NOT NULL,
      PRIMARY KEY (player_uuid, day)
    );
    CREATE INDEX IF NOT EXISTS idx_daily_skill_levels_day ON daily_skill_levels(day);
    CREATE TABLE IF NOT EXISTS player_specializations (
      player_uuid TEXT NOT NULL,
      skill TEXT NOT NULL,
      tier1 TEXT,
      tier2 TEXT,
      captured_at TEXT NOT NULL,
      PRIMARY KEY (player_uuid, skill)
    );
    CREATE TABLE IF NOT EXISTS track_promotions (
      ledger_id INTEGER PRIMARY KEY,
      player_uuid TEXT NOT NULL,
      track TEXT NOT NULL,
      level INTEGER NOT NULL,
      price INTEGER NOT NULL,
      occurred_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_track_promotions_player ON track_promotions(player_uuid, occurred_at);

    CREATE TABLE IF NOT EXISTS daily_mining (
      player_uuid TEXT NOT NULL,
      day TEXT NOT NULL,
      captured_at TEXT NOT NULL,
      values_json TEXT NOT NULL,
      PRIMARY KEY (player_uuid, day)
    );
    CREATE INDEX IF NOT EXISTS idx_daily_mining_day ON daily_mining(day);
    CREATE TABLE IF NOT EXISTS shop_listings (
      shop_id INTEGER PRIMARY KEY,
      owner_kind TEXT NOT NULL,
      owner_uuid TEXT,
      owner_name TEXT NOT NULL,
      material TEXT NOT NULL,
      special INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      buy_price INTEGER,
      sell_price INTEGER,
      stock INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_shop_listings_material ON shop_listings(material);

    CREATE TABLE IF NOT EXISTS seasonal_calendar (
      event_id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      theme TEXT NOT NULL,
      currency TEXT NOT NULL,
      first_day TEXT NOT NULL,
      last_day TEXT NOT NULL,
      activities_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS seasonal_results (
      event_id TEXT NOT NULL,
      year INTEGER NOT NULL,
      captured_at TEXT NOT NULL,
      title TEXT NOT NULL,
      theme TEXT NOT NULL,
      currency TEXT NOT NULL,
      first_day TEXT NOT NULL,
      last_day TEXT NOT NULL,
      complete INTEGER NOT NULL,
      participants INTEGER NOT NULL,
      PRIMARY KEY (event_id, year)
    );
    CREATE TABLE IF NOT EXISTS seasonal_result_activities (
      event_id TEXT NOT NULL,
      year INTEGER NOT NULL,
      activity_id TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      total INTEGER NOT NULL,
      target INTEGER NOT NULL,
      participants INTEGER NOT NULL,
      milestones_json TEXT NOT NULL,
      prized_places INTEGER NOT NULL,
      PRIMARY KEY (event_id, year, activity_id)
    );
    CREATE TABLE IF NOT EXISTS seasonal_standings (
      event_id TEXT NOT NULL,
      year INTEGER NOT NULL,
      activity_id TEXT NOT NULL,
      player_uuid TEXT NOT NULL,
      player_name TEXT NOT NULL,
      value INTEGER NOT NULL,
      PRIMARY KEY (event_id, year, activity_id, player_uuid)
    );
    CREATE INDEX IF NOT EXISTS idx_seasonal_standings_player ON seasonal_standings(player_uuid);

    -- What plain items are made from. An item can have several rows, one per way to make it.
    CREATE TABLE IF NOT EXISTS item_recipes (
      item TEXT NOT NULL,
      makes INTEGER NOT NULL,
      smelted INTEGER NOT NULL,
      ingredients_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_item_recipes_item ON item_recipes(item);

    -- Deaths in Search and Destroy matches. killer_kind is player, bot or none;
    -- a null victim_uuid is a bot. The match itself can arrive later.
    CREATE TABLE IF NOT EXISTS rwf_kills (
      match_id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      occurred_at TEXT NOT NULL,
      killer_kind TEXT NOT NULL,
      killer_uuid TEXT,
      victim_uuid TEXT,
      killer_kit TEXT,
      cause TEXT NOT NULL,
      PRIMARY KEY (match_id, sequence)
    );
    CREATE INDEX IF NOT EXISTS idx_rwf_kills_killer ON rwf_kills(killer_uuid);
    CREATE INDEX IF NOT EXISTS idx_rwf_kills_victim ON rwf_kills(victim_uuid);

    CREATE TABLE IF NOT EXISTS stargate_networks (
      name TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      owner_name TEXT,
      town_name TEXT,
      gate_count INTEGER NOT NULL DEFAULT 0,
      gate_owners_known INTEGER NOT NULL DEFAULT 0
    );
    -- Whose gates each Stargate network holds, for counting only. The UUIDs never
    -- leave the server. Complete for a network with gate_owners_known = 1.
    CREATE TABLE IF NOT EXISTS stargate_gate_owners (
      network_name TEXT NOT NULL,
      owner_uuid TEXT NOT NULL,
      gates INTEGER NOT NULL,
      newest_built_at TEXT,
      captured_at TEXT NOT NULL,
      PRIMARY KEY (network_name, owner_uuid)
    );
  `);
}
