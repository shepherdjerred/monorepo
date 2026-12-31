import type { Database } from "bun:sqlite";
import { expect, test } from "vitest";
import { GAMES_API } from "@shepherdjerred/storm-stats/shared/next/games.ts";
import { SurvivalSchema } from "@shepherdjerred/storm-stats/shared/next/games/runs.ts";
import { gamesHarness } from "./reads-harness.ts";

const id = (n: number) =>
  `70170000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function addRun(db: Database, run: number, players: readonly number[]) {
  const at = `2026-12-${String(run).padStart(2, "0")}T20:00:00.000Z`;
  db.run(
    `INSERT INTO arena_runs (run_id, event_id, occurred_at, arena_id, mode,
       started_at, ended_at, waves_cleared, victory, ominous_tier, ending,
       districts_json)
     VALUES (?, ?, ?, 'settlement', 'survival', ?, ?, ?, 0, 0, 'fallen',
             '["wharf","market"]')`,
    [`run-${String(run)}`, `event-${String(run)}`, at, at, at, run],
  );
  for (const n of players)
    db.run(
      `INSERT INTO arena_run_players (run_id, player_uuid, player_name, kills,
         deaths, crystals_earned, vaults_claimed, survival_xp,
         emeralds_spent_json, death_causes_json)
       VALUES (?, ?, ?, 0, 1, 0, 0, 0, '{"boxes":5}', '{"zombie":1}')`,
      [`run-${String(run)}`, id(n), `Tester${String(n)}`],
    );
}

async function survival(runs: number) {
  const { store, read } = gamesHarness("2026-12-31T12:00:00Z");
  store.read((db) => {
    // Only Tester1 has played since records began.
    for (const [n, played] of [
      [1, "2026-12-20T20:00:00.000Z"],
      [2, "2026-03-01T20:00:00.000Z"],
    ] as const) {
      db.run(
        `INSERT INTO players (uuid, name, name_lower, first_seen_at,
           last_seen_at) VALUES (?, ?, ?, ?, ?)`,
        [id(n), `Tester${String(n)}`, `tester${String(n)}`, played, played],
      );
      db.run(
        `INSERT INTO sessions (session_id, player_uuid, player_name,
           started_at, ended_at) VALUES (?, ?, ?, ?, ?)`,
        [`s${String(n)}`, id(n), `Tester${String(n)}`, played, played],
      );
    }
    for (let run = 1; run <= runs; run += 1) addRun(db, run, [1, 2]);
  });
  const body = await read(
    GAMES_API.survival.replace(":id", "settlement"),
    SurvivalSchema,
  );
  store.close();
  return body;
}

test("a run names only listed players and counts the rest", async () => {
  const { latest, totals } = await survival(4);
  expect(latest[0]).toMatchObject({ others: 1, round: 4, ending: "fallen" });
  expect(latest[0]?.team.map(({ name }) => name)).toEqual(["Tester1"]);
  expect(totals.openedFirst).toEqual([{ district: "wharf", runs: 4 }]);
  expect(totals.emeraldsSpent).toEqual([{ on: "boxes", emeralds: 40 }]);
});

test("causes of death wait for five runs", async () => {
  const [few, enough] = [await survival(4), await survival(5)];
  expect(few.totals.deathCauses).toBeNull();
  expect(enough.totals.deathCauses).toEqual([{ cause: "zombie", deaths: 10 }]);
});
