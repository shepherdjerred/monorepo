import { expect, test } from "vitest";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { firstKillRecord } from "./first-kill.ts";

/** Red wins every match; the first kill is Red's in the first `drawn` of them. */
function record(matches: number, drawn: number) {
  const store = StormStatsStore.open(":memory:");
  const result = store.read((db) => {
    for (let match = 0; match < matches; match += 1) {
      const id = `m${String(match)}`;
      db.run(
        `INSERT INTO rwf_matches (match_id, event_id, occurred_at, map_id,
           started_at, ended_at, duration_ms, winner_team, end_reason,
           humans_count, bots_count)
         VALUES (?, ?, ?, 'sample', ?, ?, 1, 'red', 'x', 2, 0)`,
        [
          id,
          id,
          "2026-12-01T00:00:00Z",
          "2026-12-01T00:00:00Z",
          "2026-12-01T00:00:00Z",
        ],
      );
      for (const [uuid, team] of [
        ["red", "red"],
        ["blue", "blue"],
      ] as const)
        db.run(
          `INSERT INTO rwf_match_players (match_id, player_uuid, player_name,
             team, outcome, kills, deaths, assists, damage_dealt, damage_taken,
             arms, defuses, explosions, streaks_earned, ability_uses, shots_fired, shots_hit,
             steaks, time_alive_ms, credits_paid)
           VALUES (?, ?, ?, ?, 'x', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)`,
          [id, uuid, uuid, team],
        );
      // A death nobody is credited with is not a first kill.
      const red = match < drawn;
      for (const [sequence, kind, killer, victim] of [
        [1, "none", null, "red"],
        [2, red ? "bot" : "player", red ? null : "blue", red ? "blue" : "red"],
        [3, "player", red ? "blue" : "red", red ? "red" : "blue"],
      ] as const)
        db.run(
          `INSERT INTO rwf_kills (match_id, sequence, occurred_at, killer_kind,
             killer_uuid, victim_uuid, cause)
           VALUES (?, ?, '2026-12-01T00:00:00Z', ?, ?, ?, 'x')`,
          [id, sequence, kind, killer, victim],
        );
    }
    return firstKillRecord(db);
  });
  store.close();
  return result;
}

test("counts the matches the first side went on to win", () => {
  expect(record(20, 13)).toEqual({ matches: 20, won: 13 });
});

test("says nothing below twenty matches", () => {
  expect(record(19, 10)).toBeNull();
});
