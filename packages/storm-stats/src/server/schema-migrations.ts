import type { Database } from "bun:sqlite";
import { finishStoredResets } from "./details/player-reset.ts";
import { SURVIVAL_RUN_COLUMNS } from "./ingest/arena-runs.ts";

// Column migrations for databases created before a column existed or changed. Each one is guarded,
// so running them on a current database is a no-op.

function columnNamesFor(db: Database, table: string): Set<string> {
  const cols = db
    .query<{ name: string }, []>(`PRAGMA table_info(${table})`)
    .all();
  return new Set(cols.map((col) => col.name));
}

export function migrateLegacyColumns(db: Database): void {
  migratePlayerGameplayColumns(db);
  migrateV3Columns(db);
  migrateSurvivalRunColumns(db);
  if (!columnNamesFor(db, "town_details").has("claim_limit")) {
    db.run("ALTER TABLE town_details ADD COLUMN claim_limit INTEGER;");
  }
  if (!columnNamesFor(db, "stargate_networks").has("gate_owners_known")) {
    db.run(
      "ALTER TABLE stargate_networks ADD COLUMN gate_owners_known INTEGER NOT NULL DEFAULT 0;",
    );
  }
  if (!columnNamesFor(db, "shop_trades").has("shop_id")) {
    db.run("ALTER TABLE shop_trades ADD COLUMN shop_id INTEGER;");
  }
  // The game sent no results before these columns existed.
  const results = columnNamesFor(db, "seasonal_result_activities");
  if (!results.has("milestones_json")) {
    db.run(
      "ALTER TABLE seasonal_result_activities ADD COLUMN milestones_json TEXT NOT NULL DEFAULT '[]';",
    );
  }
  if (!results.has("prized_places")) {
    db.run(
      "ALTER TABLE seasonal_result_activities ADD COLUMN prized_places INTEGER NOT NULL DEFAULT 0;",
    );
  }
  // Deployed databases have the count under its first name.
  if (columnNamesFor(db, "town_visits").has("visits")) {
    db.run("ALTER TABLE town_visits RENAME COLUMN visits TO visitors;");
  }
  // After the column exists, which an older database gains just above.
  db.run(
    "CREATE INDEX IF NOT EXISTS idx_shop_trades_shop ON shop_trades(shop_id, occurred_at);",
  );
  finishStoredResets(db);
}

function migrateSurvivalRunColumns(db: Database): void {
  for (const [table, columns] of Object.entries(SURVIVAL_RUN_COLUMNS)) {
    const names = columnNamesFor(db, table);
    for (const column of columns) {
      const [name = ""] = column.split(" ");
      if (!names.has(name)) {
        db.run(`ALTER TABLE ${table} ADD COLUMN ${column};`);
      }
    }
  }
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

  const bounceCols = columnNamesFor(db, "connection_bounces");
  if (!bounceCols.has("kick_cause")) {
    db.run("ALTER TABLE connection_bounces ADD COLUMN kick_cause TEXT;");
  }
  if (!bounceCols.has("context_json")) {
    db.run("ALTER TABLE connection_bounces ADD COLUMN context_json TEXT;");
  }

  const healthCols = columnNamesFor(db, "server_health_samples");
  if (!healthCols.has("simulation_level")) {
    db.run(
      "ALTER TABLE server_health_samples ADD COLUMN simulation_level INTEGER;",
    );
  }
  if (!healthCols.has("simulation_distance")) {
    db.run(
      "ALTER TABLE server_health_samples ADD COLUMN simulation_distance INTEGER;",
    );
  }
  if (!healthCols.has("monster_cap")) {
    db.run("ALTER TABLE server_health_samples ADD COLUMN monster_cap INTEGER;");
  }
  if (!healthCols.has("animal_cap")) {
    db.run("ALTER TABLE server_health_samples ADD COLUMN animal_cap INTEGER;");
  }
}

/**
 * The plugin leaves a plot's biome unset until the owner picks one, so
 * `creative_plots.biome` must accept NULL. SQLite cannot relax NOT NULL in
 * place; rebuild the table and keep its rows.
 */
export function setAsideCreativePlotsWithRequiredBiome(db: Database): boolean {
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
