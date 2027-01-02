/** A made-up server for the Overview's read tests. */
import type { Database } from "bun:sqlite";
import {
  openSeededTestApps,
  requestJson,
} from "@shepherdjerred/storm-stats/server/test-harness.ts";

export const NOW = new Date("2026-12-31T20:00:00.000Z");

export const uuid = (n: number) =>
  `57040000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const EMPTIED = [
  "players",
  "shard_events",
  "arena_runs",
  "advancement_events",
  "towns_directory",
  "economy_daily_flows",
  "seasonal_state",
  "rwf_matches",
];

/** Answers one read on a server holding only what `fill` adds. */
export async function answer(
  path: string,
  fill: (db: Database) => void,
): Promise<unknown> {
  const { store, publicApp, setRedesignEnabled } = openSeededTestApps(NOW);
  setRedesignEnabled(true);
  store.read((db) => {
    for (const table of EMPTIED) db.run(`DELETE FROM ${table}`);
    db.run(
      `UPDATE server_state SET online_players_json = '[]', towns_json = '[]',
         peak_online_all_time = 0, peak_online_at = NULL,
         snapshot_captured_at = NULL`,
    );
    fill(db);
  });
  const body = await requestJson(publicApp, path);
  store.close();
  return body;
}

/** A player, with a session on `playedAt` unless that is null. */
export function addPlayer(
  db: Database,
  n: number,
  name: string,
  options: {
    readonly playedAt?: string | null;
    /** Active hours. */
    readonly hours?: number;
    readonly awayHours?: number;
    readonly mobs?: number;
  } = {},
): string {
  const id = uuid(n);
  const {
    playedAt = "2026-12-01T20:00:00.000Z",
    hours = 1,
    awayHours = 0,
    mobs = 0,
  } = options;
  db.run(
    `INSERT INTO players (uuid, name, name_lower, first_seen_at, last_seen_at, mob_kills)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      id,
      name,
      name.toLowerCase(),
      "2020-01-01T00:00:00.000Z",
      NOW.toISOString(),
      mobs,
    ],
  );
  if (playedAt !== null)
    db.run(
      `INSERT INTO sessions (session_id, player_uuid, player_name, started_at, ongoing, connected_ms, active_ms)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
      [
        `session-${id}`,
        id,
        name,
        playedAt,
        (hours + awayHours) * 3_600_000,
        hours * 3_600_000,
      ],
    );
  return id;
}

export function addForge(
  db: Database,
  player: string,
  tier: number,
  at: string,
): void {
  db.run(
    `INSERT INTO shard_events (event_id, occurred_at, player_uuid, player_name,
       item_material, from_tier, to_tier, outcome, shards_spent, world)
     VALUES (?, ?, ?, 'x', 'NETHERITE_SWORD', ?, ?, 'upgraded', 1, 'world')`,
    [`${at} ${player}`, at, player, tier - 1, tier],
  );
}

export function addArenaRun(
  db: Database,
  run: {
    readonly id: string;
    readonly arena?: string;
    readonly mode?: "classic" | "survival";
    readonly at: string;
    readonly waves: number;
    readonly victory: boolean;
    readonly team: readonly string[];
  },
): void {
  db.run(
    `INSERT INTO arena_runs (run_id, event_id, occurred_at, arena_id, mode,
       started_at, ended_at, waves_cleared, victory, ominous_tier)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    [
      run.id,
      run.id,
      run.at,
      run.arena ?? "colosseum",
      run.mode ?? "classic",
      run.at,
      run.at,
      run.waves,
      run.victory ? 1 : 0,
    ],
  );
  for (const [index, player] of run.team.entries())
    db.run(
      `INSERT INTO arena_run_players (run_id, player_uuid, player_name,
         kills, deaths, crystals_earned, vaults_claimed, survival_xp)
       VALUES (?, ?, 'x', ?, 0, 0, 0, 0)`,
      [run.id, player, run.team.length - index],
    );
}

export function addTown(
  db: Database,
  town: {
    readonly name: string;
    readonly claims: number;
    readonly owner: string;
    readonly createdAt?: string;
    readonly kind?: "town" | "camp" | "heritage";
  },
): void {
  db.run(
    `INSERT INTO towns_directory (name, members, claims, kind, owner_name, created_at)
     VALUES (?, 1, ?, ?, ?, ?)`,
    [
      town.name,
      town.claims,
      town.kind ?? "town",
      town.owner,
      town.createdAt ?? "2026-12-20T20:00:00.000Z",
    ],
  );
}
