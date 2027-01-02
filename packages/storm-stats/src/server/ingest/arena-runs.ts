import type { Database } from "bun:sqlite";
import { RESET_PLAYER_UUID } from "@shepherdjerred/storm-stats/server/details/clear-history.ts";
import type { IngestEvent } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { observe } from "./insights.ts";
import { ensurePlayerRow } from "./sessions.ts";

type ArenaRun = Extract<IngestEvent, { type: "arena_run_completed" }>;

/** Added after the tables. Settlement and Rustworks only; null when not recorded. */
export const SURVIVAL_RUN_COLUMNS = {
  arena_runs: ["ending TEXT", "districts_json TEXT"],
  arena_run_players: [
    "emeralds_earned INTEGER",
    "round_reached INTEGER",
    "emeralds_spent_json TEXT",
    "districts_opened INTEGER",
    "box_pulls INTEGER",
    "upgrades_json TEXT",
    "death_causes_json TEXT",
  ],
} as const;

function jsonOrNull(value: unknown): string | null {
  return value === undefined ? null : JSON.stringify(value);
}

function insertPlayer(
  db: Database,
  runId: string,
  p: ArenaRun["players"][number],
): void {
  db.query(
    `INSERT INTO arena_run_players (
      run_id, player_uuid, player_name, arena_class,
      kills, deaths, crystals_earned, vaults_claimed, survival_xp,
      emeralds_earned, round_reached, emeralds_spent_json, districts_opened,
      box_pulls, upgrades_json, death_causes_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    runId,
    p.uuid,
    p.name,
    p.arenaClass,
    p.kills,
    p.deaths,
    p.crystalsEarned,
    p.vaultsClaimed,
    p.survivalXp,
    p.emeraldsEarned ?? null,
    p.survival?.roundReached ?? null,
    jsonOrNull(p.survival?.emeraldsSpent),
    p.survival?.districtsOpened ?? null,
    p.survival?.boxPulls ?? null,
    jsonOrNull(p.survival?.upgrades),
    jsonOrNull(p.survival?.deathCauses),
  );
}

export function applyArenaRunCompleted(
  db: Database,
  event: ArenaRun,
  touched: Set<string>,
): void {
  db.query(
    `INSERT OR REPLACE INTO arena_runs (
      run_id, event_id, occurred_at, arena_id, mode, started_at, ended_at,
      waves_cleared, victory, ominous_tier, ending, districts_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    event.runId,
    event.eventId,
    event.occurredAt,
    event.arenaId,
    event.mode,
    event.startedAt,
    event.endedAt,
    event.wavesCleared,
    event.victory ? 1 : 0,
    event.ominousTier,
    event.survival?.ending ?? null,
    jsonOrNull(event.survival?.districtsOpened),
  );
  if (event.survival !== undefined) {
    observe(db, "survival_runs", event.endedAt);
  }

  db.query("DELETE FROM arena_run_players WHERE run_id = ?").run(event.runId);
  for (const p of event.players) {
    if (p.uuid !== RESET_PLAYER_UUID) {
      touched.add(p.uuid);
      ensurePlayerRow(db, {
        uuid: p.uuid,
        name: p.name,
        seenAt: event.occurredAt,
      });
    }
    insertPlayer(db, event.runId, p);
  }
}
