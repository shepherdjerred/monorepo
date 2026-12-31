import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import type { z } from "zod";
import { OWNER_PLAYER_UUID } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { registerNextReads } from "@shepherdjerred/storm-stats/server/next/reads.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { RwfMatchDetailResponseSchema } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  BotsSchema,
  GamesOverviewSchema,
  KitsSchema,
  MapsSchema,
  MatchListSchema,
  PlayerLookupSchema,
  SearchAndDestroySchema,
} from "@shepherdjerred/storm-stats/shared/next/games.ts";

const ada = "a0000000-0000-4000-8000-000000000001";
const bex = "a0000000-0000-4000-8000-000000000002";
const unnamed = "a0000000-0000-4000-8000-000000000003";
const npc = "a0000000-0000-2000-8000-000000000004";
const at = "2026-03-02T20:00:00.000Z";

const PEOPLE = [
  { uuid: ada, name: "Ada", wins: 3, kills: 9 },
  { uuid: bex, name: "Bex", wins: 1, kills: 20 },
  // The plugin's stand-in for a name it doesn't know.
  { uuid: unnamed, name: "Player-a0000000", wins: 9, kills: 99 },
  { uuid: OWNER_PLAYER_UUID, name: "Owner", wins: 8, kills: 88 },
];

const store = StormStatsStore.open(":memory:");
const app = new Hono();
registerNextReads(app, {
  store,
  now: () => new Date("2026-03-09T12:00:00Z"),
  viewer: "public",
  enabled: () => Promise.resolve(true),
});

function match(
  id: string,
  endedAt: string,
  winner: string | null,
  lines: readonly {
    readonly uuid: string | null;
    readonly name: string;
    readonly kills: number;
    readonly shots?: readonly [fired: number, hit: number];
  }[],
) {
  store.read((db) => {
    db.query(
      `INSERT INTO rwf_matches (match_id, event_id, occurred_at, map_id,
         started_at, ended_at, duration_ms, winner_team, end_reason,
         humans_count, bots_count)
       VALUES (?, ?, ?, 'mountains', ?, ?, 150000, ?, ?, ?, 3)`,
    ).run(
      id,
      id,
      endedAt,
      endedAt,
      endedAt,
      winner,
      winner === null ? "STOPPED" : "LAST_TEAM_STANDING",
      lines.length,
    );
    for (const line of lines) {
      const [fired, hit] = line.shots ?? [0, 0];
      db.query(
        `INSERT INTO rwf_match_players (match_id, player_uuid, player_name,
           team, kit, outcome, kills, deaths, assists, damage_dealt,
           damage_taken, arms, defuses, explosions, streaks_earned,
           ability_uses, shots_fired, shots_hit, steaks, time_alive_ms,
           credits_paid)
         VALUES (?, ?, ?, 'RED', 'trooper', 'WIN', ?, 1, 1, 40, 10, 1, 0, 0, 0,
                 2, ?, ?, 0, 60000, 5)`,
      ).run(id, line.uuid, line.name, line.kills, fired, hit);
    }
  });
}

beforeAll(() => {
  store.read((db) => {
    for (const person of PEOPLE) {
      db.query(
        `INSERT INTO players (uuid, name, name_lower, first_seen_at, last_seen_at)
         VALUES (?, ?, lower(?), ?, ?)`,
      ).run(person.uuid, person.name, person.name, at, at);
      db.query(
        `INSERT INTO player_gameplay (player_uuid, player_name, captured_at,
           rwf_matches, rwf_wins, rwf_losses, rwf_kills, rwf_deaths)
         VALUES (?, ?, ?, 10, ?, 1, ?, 2)`,
      ).run(person.uuid, person.name, at, person.wins, person.kills);
      db.query(
        `INSERT INTO player_bot_bonds (player_uuid, personality_id, bot_name,
           matches_together)
         VALUES (?, 'p1', 'Sample_Bot', 2)`,
      ).run(person.uuid);
    }
  });
  match("new", at, "RED", [
    { uuid: ada, name: "Ada", kills: 4, shots: [20, 10] },
    { uuid: bex, name: "Bex", kills: 2, shots: [2, 2] },
    { uuid: unnamed, name: "Player-a0000000", kills: 7 },
    { uuid: npc, name: "Guard", kills: 30 },
  ]);
  match("stopped", "2026-03-01T20:00:00.000Z", null, []);
  // Before Stats begins, by Pacific date.
  match("old", "2026-01-01T07:00:00.000Z", "BLUE", [
    { uuid: ada, name: "Ada", kills: 50 },
  ]);
});

afterAll(() => {
  store.close();
});

async function read<T>(path: string, schema: z.ZodType<T>): Promise<T> {
  const response = await app.request(path);
  expect(response.status).toBe(200);
  return schema.parse(await response.json());
}

const names = (rows: readonly { readonly name: string }[]) =>
  rows.map(({ name }) => name);

describe("the games reads", () => {
  test("rank only named people and count everyone", async () => {
    const data = await read(
      "/api/v1/games/search-and-destroy",
      SearchAndDestroySchema,
    );
    expect(names(data.board.rows)).toEqual(["Ada", "Bex"]);
    expect(data.board.page.ranks).toEqual([1, 2]);
    expect(names(data.players)).toEqual(["Ada", "Bex"]);
    expect(data.matches).toBe(2);
    // The unnamed player's kills count; the NPC's and the old match's don't.
    expect(data.kills).toBe(13);
    expect(data.arms).toBe(3);
    expect(data.kitKills.kits).toEqual(["trooper"]);
    expect(data.kitKills.rows.map((row) => row.kills)).toEqual([[4], [2]]);
    expect(data.lengths).toEqual([0, 0, 2, 0, 0, 0]);
    expect(data.endings).toEqual({ lastTeam: 1, draw: 0, stopped: 1 });
    // Aim needs 20 shots, so two of two doesn't count.
    expect(data.records.find((record) => record.kind === "aim")).toMatchObject({
      value: 50,
      player: { name: "Ada" },
    });
    expect(data.records.find((record) => record.kind === "kills")?.value).toBe(
      4,
    );
  });

  test("take the board parameters old links carry", async () => {
    const data = await read(
      "/api/v1/games/search-and-destroy?board=rwf&order=kills&direction=descending&player=be",
      SearchAndDestroySchema,
    );
    expect(names(data.board.rows)).toEqual(["Bex"]);
    expect(data.board.page.ranks).toEqual([1]);
    const bad = await app.request("/api/v1/games/search-and-destroy?nope=1");
    expect(bad.status).toBe(400);
  });

  test("leave unnamed players out of matches and scoreboards", async () => {
    const list = await read("/api/v1/games/matches", MatchListSchema);
    expect(list.total).toBe(2);
    expect(list.matches[0]?.mostKills).toMatchObject({
      player: { name: "Ada" },
      kills: 4,
    });
    const detail = await read(
      "/api/v1/games/matches/new",
      RwfMatchDetailResponseSchema,
    );
    expect(detail.players.map(({ name, uuid }) => [name, uuid])).toEqual([
      // An NPC is a bot.
      ["Guard", null],
      ["Ada", ada],
      ["Bex", bex],
    ]);
  });

  test("know nothing of matches before 2026 or unnamed players", async () => {
    for (const path of [
      "/api/v1/games/matches/old",
      "/api/v1/games/matches/nothing",
      `/api/v1/games/players/${unnamed}`,
    ]) {
      const response = await app.request(path);
      expect(response.status).toBe(404);
    }
  });

  test("look a player up from their scoreboards", async () => {
    const data = await read(`/api/v1/games/players/${ada}`, PlayerLookupSchema);
    expect(data.scoreboards).toBe(1);
    expect(data.kits).toEqual([{ kit: "trooper", matches: 1 }]);
    expect(data.perMatch.kills).toBe(4);
  });

  test("total kits and maps", async () => {
    const { kits, scoreboards } = await read("/api/v1/games/kits", KitsSchema);
    expect(scoreboards).toBe(1);
    expect(kits).toMatchObject([
      { kit: "trooper", matches: 3, kills: 13, best: { name: "Ada" } },
    ]);
    const { maps } = await read("/api/v1/games/maps", MapsSchema);
    expect(maps).toMatchObject([
      {
        mapId: "mountains",
        matches: 2,
        teamWins: [{ team: "RED", wins: 1 }],
        noWinner: 1,
        killsPerMatch: 6.5,
      },
    ]);
  });

  test("count the bots people play with, and sum up the overview", async () => {
    const { playedWith } = await read("/api/v1/games/bots", BotsSchema);
    // Ada, Bex and the unnamed player; not the excluded account.
    expect(playedWith).toEqual([{ id: "p1", name: "Sample_Bot", matches: 6 }]);
    const overview = await read("/api/v1/games", GamesOverviewSchema);
    expect(overview.matches).toBe(2);
    expect(overview.topKills.map((row) => row.player.name)).toEqual([
      "Bex",
      "Ada",
    ]);
  });
});
