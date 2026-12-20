import type { Database } from "bun:sqlite";
import type { ServerHealthSnapshot } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import { parseStoredHealthJson } from "@shepherdjerred/storm-stats/server/schema-domains.ts";
import { DAY_MS } from "@shepherdjerred/storm-stats/server/time.ts";

export function applyServerHealthSample(
  db: Database,
  capturedAt: string,
  onlinePlayersCount: number,
  health: ServerHealthSnapshot,
): void {
  let loadedChunks = 0;
  let entities = 0;
  for (const w of health.worlds) {
    loadedChunks += w.loadedChunks;
    entities += w.entities;
  }

  db.query(
    `INSERT OR REPLACE INTO server_health_samples (
      captured_at, tps_1m, tps_5m, tps_15m, mspt_avg, mspt_p95, mspt_max,
      heap_used_mb, heap_max_mb, loaded_chunks, entities, online_players,
      active_bots, active_rwf_matches, active_arena_runs,
      windmill_raining, windmill_thundering, moon_phase, worlds_json,
      simulation_level, simulation_distance, monster_cap, animal_cap
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    capturedAt,
    health.tps1m,
    health.tps5m,
    health.tps15m,
    health.msptAvg,
    health.msptP95,
    health.msptMax,
    health.heapUsedMb,
    health.heapMaxMb,
    loadedChunks,
    entities,
    onlinePlayersCount,
    health.activeBots,
    health.activeRwfMatches,
    health.activeArenaRuns,
    health.windmillRaining ? 1 : 0,
    health.windmillThundering ? 1 : 0,
    health.moonPhase,
    JSON.stringify(health.worlds),
    health.simulationLevel ?? null,
    health.simulationDistance ?? null,
    health.monsterCap ?? null,
    health.animalCap ?? null,
  );

  const maxRow = db
    .query<{ max_at: string | null }, []>(
      "SELECT MAX(captured_at) AS max_at FROM server_health_samples",
    )
    .get();
  if (maxRow !== null && maxRow.max_at !== null) {
    const cutoffIso = new Date(
      Date.parse(maxRow.max_at) - 30 * DAY_MS,
    ).toISOString();
    db.query("DELETE FROM server_health_samples WHERE captured_at < ?").run(
      cutoffIso,
    );
  }

  const stateRow = db
    .query<{ health_json: string | null }, []>(
      "SELECT health_json FROM server_state WHERE id = 1",
    )
    .get();
  const existingHealth = parseStoredHealthJson(stateRow?.health_json ?? null);
  if (existingHealth === null || existingHealth.capturedAt <= capturedAt) {
    db.query("UPDATE server_state SET health_json = ? WHERE id = 1").run(
      JSON.stringify({ ...health, capturedAt }),
    );
  }
}
