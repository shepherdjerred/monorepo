import { Database } from "bun:sqlite";
import { expect, test } from "vitest";
import {
  BOARD_SIZE,
  MinigamesQuerySchema,
} from "@shepherdjerred/storm-stats/shared/minigames.ts";
import { initializeSchema } from "@shepherdjerred/storm-stats/server/schema.ts";
import { queryMinigamesOverview } from "./minigames.ts";
import { pageLeaderboard } from "./minigames-pages.ts";

test("search and secondary sorts preserve competition rank within the selected arena", () => {
  const rows = [
    { name: "Fox", uuid: "fox", arena: "Frost", xp: 10 },
    { name: "Scout", uuid: "scout", arena: "Forge", xp: 9 },
    { name: "Sneak", uuid: "sneak", arena: "Forge", xp: 9 },
    { name: "Ranger", uuid: "ranger", arena: "Forge", xp: 7 },
  ];
  const options = {
    score: (row: (typeof rows)[number]) => row.xp,
    group: (row: (typeof rows)[number]) => row.arena,
  };
  const filters = { board: "survival", group: "Forge" } as const;
  const filtered = pageLeaderboard(
    rows,
    "survival",
    { ...filters, player: "raN" },
    options,
  );
  expect(filtered.meta).toEqual({
    total: 1,
    ranks: [3],
    groups: ["Forge", "Frost"],
  });
  const reversed = pageLeaderboard(
    rows,
    "survival",
    { ...filters, order: "xp", direction: "ascending" },
    options,
  );
  expect(reversed.meta.ranks).toEqual([3, 1, 1]);
  expect(reversed.rows[0]?.name).toBe("Ranger");
  expect(MinigamesQuerySchema.safeParse({ page: "0" }).success).toBe(false);
});

test("unfiltered arena pages rank the selected numeric column within each arena before search", () => {
  const rows = [
    { name: "Lark", uuid: "lark", arena: "Forge", xp: 60, runs: 5 },
    { name: "Ari", uuid: "ari", arena: "Frost", xp: 50, runs: 2 },
    { name: "Fox", uuid: "fox", arena: "Forge", xp: 40, runs: 8 },
  ];
  const options = {
    score: (row: (typeof rows)[number]) => row.xp,
    group: (row: (typeof rows)[number]) => row.arena,
  };
  const query = {
    board: "survival",
    order: "runs",
    direction: "ascending",
  } as const;
  const sorted = pageLeaderboard(rows, "survival", query, options);
  expect(sorted.rows.map((row) => row.name)).toEqual(["Lark", "Fox", "Ari"]);
  expect(sorted.meta.ranks).toEqual([2, 1, 1]);
  expect(
    pageLeaderboard(rows, "survival", { ...query, player: "lark" }, options)
      .meta.ranks,
  ).toEqual([2]);
});

test("recent matches and career leaders continue beyond the original limits", () => {
  const db = new Database(":memory:");
  try {
    initializeSchema(db);
    const now = "2026-12-01T12:00:00.000Z";
    for (let index = 0; index < 32; index++) {
      const key = String(index).padStart(2, "0");
      db.query(
        "INSERT INTO rwf_matches VALUES(?,?,?,?,?,?,0,NULL,'complete',1,0)",
      ).run(key, key, now, "map", now, now);
      db.query(
        "INSERT INTO players(uuid,name,name_lower,first_seen_at,last_seen_at) VALUES(?,?,?,?,?)",
      ).run(key, key, key, now, now);
      db.query(
        "INSERT INTO player_gameplay(player_uuid,player_name,captured_at,rwf_matches,rwf_wins) VALUES(?,?,?,32,?)",
      ).run(key, key, now, 32 - index);
    }
    const second = queryMinigamesOverview(db, now, { matchPage: 2, page: 2 });
    expect(second.rwfRecentMatches[0]?.matchId).toBe(String(BOARD_SIZE));
    expect(second.rwfRecentMatches).toHaveLength(32 - BOARD_SIZE);
    expect(second.rwfLeaders).toHaveLength(32 - BOARD_SIZE);
    expect(second.boards?.rwf.ranks[0]).toBe(BOARD_SIZE + 1);
    const searched = queryMinigamesOverview(db, now, { player: "31" });
    expect(searched.rwfLeaders[0]?.uuid).toBe("31");
    expect(searched.boards?.rwf.ranks).toEqual([32]);
  } finally {
    db.close();
  }
});

const NOW = "2026-12-31T20:00:00.000Z";

function openDatabase(): Database {
  const db = new Database(":memory:");
  initializeSchema(db);
  return db;
}

function addRun(
  db: Database,
  arenaId: string,
  mode: "classic" | "survival",
  reached: number,
): void {
  db.query(
    `INSERT INTO arena_runs (run_id, event_id, occurred_at, arena_id, mode, started_at, ended_at, waves_cleared, victory, ominous_tier)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
  ).run(
    `${arenaId}-run`,
    `${arenaId}-event`,
    NOW,
    arenaId,
    mode,
    NOW,
    NOW,
    reached,
  );
}

function addBestWaves(db: Database, waves: Record<string, number>): void {
  db.query(
    `INSERT INTO players (uuid, name, name_lower, first_seen_at, last_seen_at)
     VALUES ('alice', 'Alice', 'alice', ?, ?)`,
  ).run(NOW, NOW);
  db.query(
    `INSERT INTO player_gameplay (player_uuid, player_name, captured_at, arena_waves_json)
     VALUES ('alice', 'Alice', ?, ?)`,
  ).run(NOW, JSON.stringify(waves));
}

test("a survival run that got further does not raise the highest wave", () => {
  const db = openDatabase();
  addRun(db, "colosseum", "classic", 12);
  addRun(db, "settlement", "survival", 31);

  const { arenaKpis, arenaRecentRuns } = queryMinigamesOverview(db, NOW);

  expect(arenaKpis.highestWave).toBe(12);
  expect(arenaKpis.totalRuns).toBe(2);
  expect(arenaRecentRuns).toHaveLength(2);
});

test("a player's best survival round does not raise the highest wave", () => {
  const db = openDatabase();
  addRun(db, "colosseum", "classic", 12);
  addBestWaves(db, { colosseum: 15, settlement: 31, rustworks: 27 });

  expect(queryMinigamesOverview(db, NOW).arenaKpis.highestWave).toBe(15);
});

test("survival alone leaves the highest wave at zero", () => {
  const db = openDatabase();
  addRun(db, "rustworks", "survival", 27);

  expect(queryMinigamesOverview(db, NOW).arenaKpis.highestWave).toBe(0);
});
