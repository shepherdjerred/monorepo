import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "vitest";
import { BOARD_SIZE } from "@shepherdjerred/storm-stats/shared/minigames.ts";
import { UNKNOWN_PLAYER_NAME } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { queryPvpOverview } from "./queries/combat-gameplay.ts";
import { queryEconomyOverview } from "./queries/economy.ts";
import { queryMinigamesOverview } from "./queries/minigames.ts";
import { queryPlayersDirectory } from "./queries/players.ts";
import { initializeSchema } from "./schema.ts";

const NOW = "2026-12-01T12:00:00.000Z";
let db: Database;

/** `count` players, best first; every even-numbered one has no name. */
function seed(count: number): void {
  for (let index = 0; index < count; index++) {
    const uuid = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
    const name =
      index % 2 === 0 ? UNKNOWN_PLAYER_NAME : `Tester${String(index)}`;
    const score = count - index;
    db.query(
      "INSERT INTO players(uuid,name,name_lower,first_seen_at,last_seen_at,pvp_kills) VALUES(?,?,?,?,?,?)",
    ).run(uuid, name, name.toLowerCase(), NOW, NOW, score);
    db.query(
      "INSERT INTO player_gameplay(player_uuid,player_name,captured_at,crystals,rwf_matches,rwf_wins) VALUES(?,?,?,?,1,?)",
    ).run(uuid, name, NOW, score, score);
  }
}

beforeEach(() => {
  db = new Database(":memory:");
  initializeSchema(db);
  seed(60);
});

afterEach(() => {
  db.close();
});

test("unnamed players leave leaderboards before ranking, so positions have no gaps", () => {
  const games = queryMinigamesOverview(db, NOW);

  expect(games.boards?.rwf.total).toBe(30);
  expect(games.boards?.rwf.ranks).toEqual(
    Array.from({ length: BOARD_SIZE }, (_, index) => index + 1),
  );
  expect(games.rwfLeaders[0]?.name).toBe("Tester1");
  // Server totals still count everyone.
  expect(games.rwfKpis.uniquePlayers).toBe(60);
});

test("unnamed players are removed before a list is limited", () => {
  const pvp = queryPvpOverview(db, NOW);
  expect(pvp.topWarriors).toHaveLength(25);
  expect(pvp.topWarriors.map((row) => row.name)).not.toContain(
    UNKNOWN_PLAYER_NAME,
  );

  const economy = queryEconomyOverview(db, NOW);
  expect(economy.baltop).toHaveLength(30);
  expect(economy.baltop[0]?.name).toBe("Tester1");
});

test("only staff see unnamed players in the directory", () => {
  expect(queryPlayersDirectory(db, {}, "public", NOW).total).toBe(30);
  expect(queryPlayersDirectory(db, {}, "staff", NOW).total).toBe(60);
});
