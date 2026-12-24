import { Database } from "bun:sqlite";
import { expect, test } from "vitest";
import { initializeSchema } from "@shepherdjerred/storm-stats/server/schema.ts";
import { queryPvpOverview } from "./combat-gameplay.ts";
import { HIGHEST_MOB_KILLS_SQL } from "./highest-mob-kills.ts";

const NOW = "2026-12-23T20:00:00.000Z";

function openDatabase(): Database {
  const db = new Database(":memory:");
  initializeSchema(db);
  return db;
}

function addPlayer(db: Database, uuid: string, mobKills: number): void {
  db.query(
    `INSERT INTO players (uuid, name, name_lower, first_seen_at, last_seen_at, mob_kills)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(uuid, uuid, uuid, NOW, NOW, mobKills);
}

type CombatRow = {
  readonly killer: string | null;
  readonly kind: "pve_kill" | "pvp" | "pve_death";
  readonly mobLevel: number | null;
};

function addCombat(db: Database, row: CombatRow): void {
  db.query(
    `INSERT INTO combat_events (event_id, occurred_at, combat_kind, killer_uuid, weapon, world, mob_level)
     VALUES (?, ?, ?, ?, 'SWORD', 'overworld', ?)`,
  ).run(crypto.randomUUID(), NOW, row.kind, row.killer, row.mobLevel);
}

function addProgression(db: Database, uuid: string, level: number): void {
  db.query(
    `INSERT INTO player_progression (player_uuid, captured_at, highest_mob_level_slain)
     VALUES (?, ?, ?)`,
  ).run(uuid, NOW, level);
}

test("highest mob kills take the best of combat events and progression", () => {
  const db = openDatabase();
  addPlayer(db, "events-win", 2);
  addPlayer(db, "progression-wins", 1);
  addPlayer(db, "progression-only", 0);
  addPlayer(db, "no-kills", 0);
  addPlayer(db, "not-mob-kills", 0);

  addCombat(db, { killer: "events-win", kind: "pve_kill", mobLevel: 4 });
  addCombat(db, { killer: "events-win", kind: "pve_kill", mobLevel: 9 });
  addProgression(db, "events-win", 5);
  addCombat(db, { killer: "progression-wins", kind: "pve_kill", mobLevel: 3 });
  addProgression(db, "progression-wins", 7);
  addProgression(db, "progression-only", 6);
  // None of these is a leveled mob kill by a known player.
  addCombat(db, { killer: "not-mob-kills", kind: "pvp", mobLevel: 50 });
  addCombat(db, { killer: "not-mob-kills", kind: "pve_death", mobLevel: 50 });
  addCombat(db, { killer: "not-mob-kills", kind: "pve_kill", mobLevel: null });
  addCombat(db, { killer: null, kind: "pve_kill", mobLevel: 50 });

  const rows = queryPvpOverview(db, NOW).highestMobKills;

  expect(rows.map((row) => [row.uuid, row.highestMobLevel])).toEqual([
    ["events-win", 9],
    ["progression-wins", 7],
    ["progression-only", 6],
  ]);
});

test("highest mob kills never run a subquery per player", () => {
  const db = openDatabase();
  const plan = db
    .query<{ detail: string }, []>(
      `EXPLAIN QUERY PLAN ${HIGHEST_MOB_KILLS_SQL}`,
    )
    .all()
    .map((step) => step.detail);

  expect(plan.length).toBeGreaterThan(0);
  expect(plan.filter((detail) => detail.includes("CORRELATED"))).toEqual([]);
});
