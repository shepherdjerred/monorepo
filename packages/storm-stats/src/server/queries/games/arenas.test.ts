import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { OWNER_PLAYER_UUID } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import {
  ColosseumSchema,
  SurvivalSchema,
} from "@shepherdjerred/storm-stats/shared/next/games/runs.ts";
import { GamesOverviewSchema } from "@shepherdjerred/storm-stats/shared/next/games.ts";
import { gamesHarness } from "./reads-harness.ts";

const ada = "a0000000-0000-4000-8000-000000000001";
const bex = "a0000000-0000-4000-8000-000000000002";
const unnamed = "a0000000-0000-4000-8000-000000000003";
const gone = "a0000000-0000-4000-8000-000000000004";

const PEOPLE = [
  { uuid: ada, name: "Ada", played: "2026-11-26" },
  { uuid: bex, name: "Bex", played: "2026-11-26" },
  { uuid: unnamed, name: "Player-a0000000", played: "2026-11-26" },
  { uuid: OWNER_PLAYER_UUID, name: "Owner", played: "2026-11-26" },
  // Has not played since records began.
  { uuid: gone, name: "Cyd", played: "2026-11-24" },
];

const { store, app, read } = gamesHarness("2026-12-09T12:00:00Z");

type Fighter = readonly [
  uuid: string,
  arenaClass: string | null,
  kills: number,
];

function run(
  id: string,
  where: "colosseum" | "settlement" | "rustworks",
  day: string,
  {
    reached,
    won = false,
    minutes = 10,
    fighters,
  }: {
    readonly minutes?: number;
    readonly reached: number;
    readonly won?: boolean;
    readonly fighters: readonly Fighter[];
  },
) {
  const mode = where === "colosseum" ? "classic" : "survival";
  store.read((db) => {
    db.query(
      `INSERT INTO arena_runs (run_id, event_id, occurred_at, arena_id, mode,
         started_at, ended_at, waves_cleared, victory, ominous_tier)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    ).run(
      id,
      id,
      `${day}T20:10:00.000Z`,
      where,
      mode,
      `${day}T20:00:00.000Z`,
      `${day}T20:${String(minutes).padStart(2, "0")}:00.000Z`,
      reached,
      won ? 1 : 0,
    );
    for (const [uuid, arenaClass, kills] of fighters) {
      const name = PEOPLE.find((person) => person.uuid === uuid)?.name ?? "";
      db.query(
        `INSERT INTO arena_run_players (run_id, player_uuid, player_name,
           arena_class, kills, deaths, crystals_earned, vaults_claimed,
           survival_xp)
         VALUES (?, ?, ?, ?, ?, 1, 0, 0, 0)`,
      ).run(id, uuid, name, arenaClass, kills);
    }
  });
}

beforeAll(() => {
  store.read((db) => {
    for (const person of PEOPLE) {
      const at = `${person.played}T20:00:00.000Z`;
      db.query(
        `INSERT INTO players (uuid, name, name_lower, first_seen_at, last_seen_at)
         VALUES (?, ?, lower(?), ?, ?)`,
      ).run(person.uuid, person.name, person.name, at, at);
      db.query(
        `INSERT INTO sessions (session_id, player_uuid, player_name,
           started_at, ended_at)
         VALUES (?, ?, ?, ?, ?)`,
      ).run(person.uuid, person.uuid, person.name, at, at);
      db.query(
        `INSERT INTO player_survival_arena (player_uuid, arena_id, runs, xp,
           best_event)
         VALUES (?, 'survival', 2, 600, 'round_8')`,
      ).run(person.uuid);
    }
    // Runs sent before the plugin counted vaults say none; each player's own
    // total still knows. Accounts left out of statistics are not counted.
    for (const [uuid, vaults] of [
      [ada, 3],
      [bex, 2],
      [OWNER_PLAYER_UUID, 9],
    ] as const) {
      db.query(
        `INSERT INTO player_arena_detail (player_uuid, captured_at,
           vaults_claimed)
         VALUES (?, '2026-12-08T20:00:00.000Z', ?)`,
      ).run(uuid, vaults);
    }
  });
  run("old", "colosseum", "2026-12-01", {
    reached: 10,
    minutes: 0,
    fighters: [[ada, null, 0]],
  });
  run("new", "colosseum", "2026-12-02", {
    reached: 21,
    fighters: [
      [ada, "knight", 7],
      [unnamed, "archer", 3],
      [gone, "archer", 3],
    ],
  });
  run("won", "colosseum", "2026-12-03", {
    reached: 72,
    won: true,
    fighters: [[bex, null, 0]],
  });
  // Survival rounds must never count as Colosseum waves.
  run("deep", "settlement", "2026-12-04", {
    reached: 90,
    fighters: [[ada, "medic", 40]],
  });
  run("works", "rustworks", "2026-12-05", {
    reached: 5,
    fighters: [[bex, "medic", 2]],
  });
});

afterAll(() => {
  store.close();
});

describe("the arena reads", () => {
  test("count only classic runs in the Colosseum", async () => {
    const data = await read("/api/v1/games/colosseum", ColosseumSchema);
    expect(data.runs).toBe(3);
    expect(data.wavesFought).toBe(103);
    expect(data.record).toMatchObject({ wave: 72, won: true, partySize: 1 });
    expect(data.bosses[0]).toMatchObject({ wave: 10, reached: 3, beat: 2 });
    expect(data.bosses.at(-1)).toMatchObject({ wave: 72, reached: 1, beat: 1 });
    expect(data.stillGoing).toHaveLength(72);
    expect([
      data.stillGoing[0],
      data.stillGoing[9],
      data.stillGoing[10],
      data.stillGoing[71],
    ]).toEqual([3, 3, 2, 1]);
    // The step line and the bosses count "reached" the same way.
    for (const boss of data.bosses) {
      expect(data.stillGoing[boss.wave - 1]).toBe(boss.reached);
    }
    // The run with no length is left off the scatter.
    expect(data.paces).toEqual([
      { durationMs: 600_000, wave: 21, players: 3 },
      { durationMs: 600_000, wave: 72, players: 1 },
    ]);
    expect(data.beforeFirstBoss).toBe(0);
    expect(data.teams.map((team) => [team.players, team.averageWave])).toEqual([
      [1, 41],
      [3, 21],
    ]);
    // Unnamed players and those gone since records began are not listed.
    expect(data.players.rows.map((row) => row.player.name)).toEqual([
      "Bex",
      "Ada",
    ]);
    expect(data.players.rows[1]).toMatchObject({ runs: 2, bestWave: 21 });
  });

  test("count vaults the same way as the Games page", async () => {
    const colosseum = await read("/api/v1/games/colosseum", ColosseumSchema);
    const games = await read("/api/v1/games", GamesOverviewSchema);
    expect([colosseum.vaultsClaimed, games.vaultsClaimed]).toEqual([5, 5]);
  });

  test("leave runs without a class out of class and kill numbers", async () => {
    const data = await read("/api/v1/games/colosseum", ColosseumSchema);
    expect(data.classes).toEqual([
      { id: "archer", picks: 2 },
      { id: "knight", picks: 1 },
    ]);
    expect(data.fighters).toMatchObject([
      { player: { name: "Ada" }, runs: 1, kills: 7, deaths: 1 },
    ]);
  });

  test("take the parameters old leaderboard links carry", async () => {
    const data = await read(
      "/api/v1/games/colosseum?board=arena&order=runs&direction=ascending",
      ColosseumSchema,
    );
    expect(data.players.rows.map((row) => row.player.name)).toEqual([
      "Bex",
      "Ada",
    ]);
  });

  test("keep each survival arena's rounds to itself", async () => {
    const data = await read(
      "/api/v1/games/survival/settlement?board=survival&group=survival",
      SurvivalSchema,
    );
    expect(data.runs).toBe(1);
    expect(data.bestRounds).toMatchObject([
      { player: { name: "Ada" }, round: 90, others: 0 },
    ]);
    expect(data.endRounds).toEqual([0, 0, 0, 0, 1]);
    expect(data.classes).toEqual([{ id: "medic", picks: 1 }]);
    expect(data.progress.rows.map((row) => row.player.name)).toEqual([
      "Ada",
      "Bex",
    ]);
    expect(data.progress.rows[0]).toMatchObject({ xp: 600, bestRound: 8 });
    const works = await read(
      "/api/v1/games/survival/rustworks",
      SurvivalSchema,
    );
    expect(works.endRounds).toEqual([0, 1, 0, 0, 0]);
  });

  test("know no other arena", async () => {
    const response = await app.request("/api/v1/games/survival/colosseum");
    expect(response.status).toBe(404);
  });
});
