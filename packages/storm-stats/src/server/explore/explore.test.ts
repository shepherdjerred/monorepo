import { Database } from "bun:sqlite";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  ExploreQuerySchema,
  ExploreResponseSchema,
  EXPLORE_PAGE_SIZE,
} from "@shepherdjerred/storm-stats/shared/explore.ts";
import { initializeSchema } from "@shepherdjerred/storm-stats/server/schema.ts";
import { registerExploreRoute } from "@shepherdjerred/storm-stats/server/explore/explore-route.ts";
import { OWNER_PLAYER_UUID } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { overviewActivity } from "./activity-summary.ts";
import { queryExplore } from "./explore.ts";

const now = "2026-03-15T19:00:00.000Z";
let db: Database;
beforeEach(() => {
  db = new Database(":memory:");
  initializeSchema(db);
  db.query("UPDATE server_state SET last_ingest_at=?").run(now);
});
afterEach(() => db.close());

function player(id: string, first: string, platform = "java") {
  db.query(`INSERT INTO players(uuid,name,name_lower,first_seen_at,last_seen_at,platform)
    VALUES(?,?,?,?,?,?)`).run(id, id, id.toLowerCase(), first, now, platform);
}

function session(id: string, at: string, active = 600_000) {
  db.query(`INSERT INTO sessions(session_id,player_uuid,player_name,started_at,ended_at,ongoing,connected_ms,active_ms,join_address,country_code)
    VALUES(?,?,?,?,?,0,?,?,'private.example','CA')`).run(
    id + at,
    id,
    id,
    at,
    at,
    active,
    active,
  );
}

function read(params: Record<string, string> = {}) {
  return ExploreResponseSchema.parse(
    queryExplore(db, ExploreQuerySchema.parse(params), now),
  );
}

describe("exploration", () => {
  test("compares equal Pacific dates across spring DST and deduplicates sessions that cross midnight", () => {
    const at = "2026-03-08T07:55:00.000Z";
    player("A", at);
    session("A", at, 1_200_000);
    db.run(
      "UPDATE sessions SET interval_active_ms=1200000,interval_connected_ms=1200000",
    );
    for (const [day, start, end, ms] of [
      ["2026-03-07", at, "2026-03-08T08:00:00.000Z", 300_000],
      [
        "2026-03-08",
        "2026-03-08T08:00:00.000Z",
        "2026-03-08T08:15:00.000Z",
        900_000,
      ],
    ] as const) {
      db.query(`INSERT INTO session_intervals(event_id,session_id,player_uuid,started_at,ended_at,pacific_day,pacific_dow,pacific_hour,world,mode,connected_ms,active_ms)
        VALUES(?,?,'A',?,?,?,5,23,'world','survival',?,?)`).run(
        day,
        "A" + at,
        start,
        end,
        day,
        ms,
        ms,
      );
    }
    const range = { from: "2026-03-07", to: "2026-03-08" };
    const result = read(range);
    expect(result.engagement?.activationMinutes).toEqual({
      samples: 1,
      median: 20,
      p90: 20,
    });
    expect(result.current).toMatchObject({
      players: 1,
      newPlayers: 1,
      sessions: 1,
      activeHours: 0.33,
    });
    expect(result.previous).toMatchObject({
      from: "2026-03-05",
      to: "2026-03-06",
      coverage: "unavailable",
    });
    expect(result.days.map((day) => day.current.activeHours)).toEqual([
      0.08, 0.25,
    ]);
    expect(result.rates.d1).toMatchObject({
      returned: 1,
      eligible: 1,
      percent: 100,
    });
    expect(
      read({ ...range, day: "2026-03-08", metric: "returningPlayers" }).rows,
    ).toMatchObject([{ name: "A", activeHours: 0.25 }]);
  });
  test("keeps future windows pending, preserves live returns and separates known zeros from missing records", () => {
    const first = "2026-03-08T17:00:00.000Z";
    player("A", first);
    session("A", first);
    session("A", now);
    player("B", now, "bedrock");
    session("B", now);
    const params = {
      from: "2026-03-08",
      to: "2026-03-15",
      section: "retention",
    };
    const result = read(params);
    expect(result.rates.d7).toEqual({
      returned: 1,
      eligible: 1,
      live: 1,
      pending: 1,
      unavailable: 0,
      percent: 100,
    });
    expect(result.rates.d1).toMatchObject({
      eligible: 1,
      returned: 0,
      percent: 0,
    });
    expect(result.rates.d30).toMatchObject({
      eligible: 0,
      pending: 2,
      percent: null,
    });
    expect(result.rates.w1).toMatchObject({
      eligible: 1,
      live: 1,
      pending: 1,
      returned: 1,
    });
    expect(result.days[3]?.current).toMatchObject({
      players: 0,
      coverage: "complete",
    });
    expect(
      read({
        ...params,
        horizon: "w1",
        cohort: "2026-03-02",
        result: "returned",
      }).rows,
    ).toMatchObject([{ name: "A" }]);
    expect(
      read({ ...params, horizon: "d1", result: "absent" }).rows,
    ).toMatchObject([{ name: "A" }]);
    expect(read({ ...params, platform: "bedrock" }).rows).toMatchObject([
      { name: "B" },
    ]);
    player("old", "2026-02-01T12:00:00Z");
    const imported = read({ from: "2026-02-01", to: "2026-02-03" });
    expect(imported.current).toMatchObject({
      players: 1,
      sessions: null,
      activeHours: null,
    });
    expect(imported.rows[0]?.sessions).toBeNull();
    expect(
      read({ from: "2026-02-01", to: "2026-02-03" }).rates.d7,
    ).toMatchObject({ unavailable: 1, eligible: 0, percent: null });
  });
});
describe("public exploration filters", () => {
  test("distinguishes missing snapshots, known negative outcomes and milestones", () => {
    const first = "2026-03-12T19:00:00Z";
    player("A", first);
    player("B", first);
    session("A", first);
    session("B", first, 599_999);
    db.query(
      "INSERT INTO player_gameplay(player_uuid,player_name,captured_at,town_name,quests_completed) VALUES('A','A',?,'Town',0)",
    ).run(now);
    db.query("INSERT INTO player_journey VALUES('A',?,?)").run(first, now);
    const result = read();
    expect(result.comparisons).toContainEqual(
      expect.objectContaining({ milestone: "town", outcome: "yes", size: 1 }),
    );
    expect(result.comparisons).toContainEqual(
      expect.objectContaining({ milestone: "quest", outcome: "no", size: 1 }),
    );
    expect(read({ milestone: "quest", outcome: "unknown" }).rows).toMatchObject(
      [{ name: "B" }],
    );
    expect(read({ milestone: "ten", outcome: "no" }).rows).toMatchObject([
      { name: "B" },
    ]);
    expect(read({ milestone: "spawn", outcome: "yes" }).rows).toMatchObject([
      { name: "A" },
    ]);
  });
  test("reports tracked actions, repeat use on separate days and no sensitive session data", () => {
    const first = "2026-03-12T23:00:00Z";
    player("A", first);
    session("A", first);
    player(OWNER_PLAYER_UUID, first);
    session(OWNER_PLAYER_UUID, first);
    expect(read().features).toMatchObject({
      coverage: "unavailable",
      actions: [],
    });
    db.query(
      "INSERT INTO stats_collection_coverage VALUES('features',?,?)",
    ).run(first, now);
    for (const [uuid, time] of [
      ["A", first],
      ["A", now],
      [OWNER_PLAYER_UUID, now],
    ] as const) {
      db.query(
        "INSERT INTO feature_events VALUES(?,?,?,'quests','completed')",
      ).run(uuid + time, uuid, time);
    }
    db.query(
      "INSERT INTO feature_events VALUES('private','A',?,'economy','money_transferred')",
    ).run(now);
    const result = read();
    expect(result.current.players).toBe(1);
    expect(JSON.stringify(result)).not.toContain("money_transferred");
    expect(
      JSON.stringify(
        read({ platform: "java", milestone: "ten", outcome: "yes" }),
      ),
    ).not.toContain("money_transferred");
    expect(result.features.coverage).toBe("partial");
    expect(result.features.actions[0]).toEqual({
      feature: "quests",
      action: "completed",
      events: 2,
      users: 1,
      repeatUsers: 1,
    });
    expect(result.features.actions[1]?.users).toBe(0);
    expect(JSON.stringify(result)).not.toContain("private.example");
    expect(JSON.stringify(result)).not.toContain(OWNER_PLAYER_UUID);
  });
  test("has stable pages and only accepts public, bounded filters", async () => {
    const app = new Hono();
    registerExploreRoute(
      app,
      {
        getOverviewActivity: (query, time) =>
          overviewActivity(db, query, time.toISOString()),
        getExplore: (q, date) => queryExplore(db, q, date.toISOString()),
      },
      () => new Date(now),
    );
    for (let i = 0; i < EXPLORE_PAGE_SIZE + 1; i++)
      player("Player" + String(i).padStart(2, "0"), now);
    const response = await app.request("/api/v1/explore?page=2&sort=name");
    expect(response.status).toBe(200);
    const data = ExploreResponseSchema.parse(await response.json());
    expect(data.total).toBe(EXPLORE_PAGE_SIZE + 1);
    expect(data.rows).toMatchObject([{ name: "Player20" }]);
    for (const search of [
      "address=abc",
      "platform=java&platform=bedrock",
      "page=0",
      "country=US",
      "range=all",
      "range=today&day=2026-03-08",
      "from=2026-02-30",
      "from=2025-01-01&to=2026-01-01",
      "from=2026-03-15&to=2026-03-16",
      "section=retention&cohort=2026-03-11",
      "section=community&platform=java",
      "section=acquisition&group=inactive",
    ]) {
      const invalid = await app.request("/api/v1/explore?" + search);
      expect(invalid.status, search).toBe(400);
    }
  });
});

test("groups existing hosts and unknown addresses without exposing raw bounce details", () => {
  for (const id of ["A", "B", "C", OWNER_PLAYER_UUID]) {
    player(id, now);
    session(id, now);
  }
  db.run(
    "UPDATE sessions SET join_address='Join.ts-MC.NET.:25565' WHERE player_uuid='A'",
  );
  db.run(
    "UPDATE sessions SET join_address='mc.ts-mc.net.evil.invalid' WHERE player_uuid='B'",
  );
  db.run("UPDATE sessions SET join_address=NULL WHERE player_uuid='C'");
  db.query(`INSERT INTO connection_bounces(event_id,occurred_at,player_name,category,reason,join_address)
    VALUES('id',?,'sensitive','other','sensitive','MC.ts-mc.net:19132')`).run(
    now,
  );
  const result = read({ section: "acquisition" });
  expect(result.acquisition?.sources).toEqual(
    expect.arrayContaining([
      { address: "mc.ts-mc.net", sessions: 0, firstJoins: 0, bounces: 1 },
      { address: "join.ts-mc.net", sessions: 1, firstJoins: 1, bounces: 0 },
      { address: "unattributed", sessions: 2, firstJoins: 2, bounces: 0 },
    ]),
  );
  expect(result.rows).toHaveLength(0);
  expect(JSON.stringify(result)).not.toMatch(
    /sensitive|evil|private\.example/u,
  );
});

test("measures 30-day absences only with full windows and separates current sessions from completed visits", () => {
  const first = "2025-12-01T17:00:00Z";
  const selected = "2026-01-15T17:00:00Z";
  for (const id of ["A", "B"]) {
    player(id, first);
    session(id, first);
    session(id, selected, id === "A" ? 600_000 : 1_800_000);
  }
  session("B", "2026-01-10T15:00:00Z");
  session("B", "2026-01-28T13:00:00Z");
  session("A", now);
  db.query(
    "UPDATE sessions SET ongoing=1,ended_at=NULL WHERE started_at=?",
  ).run(now);
  const result = read({ from: "2026-01-15", to: "2026-01-15" });
  expect(result.engagement).toMatchObject({
    completedMinutes: { samples: 2, median: 20, p90: 28 },
    reactivated: { eligible: 2, players: 1 },
    noReturn: { eligible: 2, players: 1 },
  });
  expect(read({ range: "today" }).engagement).toMatchObject({
    completedMinutes: { samples: 0, median: null, p90: null },
    noReturn: { eligible: 0, players: 0 },
  });
});

test("community counts same-world overlap and fresh friendships without revealing pairs", () => {
  const at = "2026-03-15T18:00:00.000Z";
  for (const id of [
    "anonymOne",
    "anonymTwo",
    "anonymThree",
    OWNER_PLAYER_UUID,
  ]) {
    player(id, at);
    session(id, at);
    db.query(`INSERT INTO session_intervals(event_id,session_id,player_uuid,started_at,ended_at,pacific_day,pacific_dow,pacific_hour,world,mode,connected_ms,active_ms)
      VALUES(?,?,?,?,?,'2026-03-15',6,11,?,'survival',600000,600000)`).run(
      id,
      id + at,
      id,
      at,
      now,
      id === "anonymThree" ? "frontier" : "world",
    );
  }
  db.query("INSERT INTO friendships VALUES('anonymOne','anonymTwo',?)").run(at);
  db.query("INSERT INTO friendships VALUES(?,'anonymThree',?)").run(
    OWNER_PLAYER_UUID,
    at,
  );
  db.query("INSERT INTO stats_collection_coverage VALUES('friends',?,?)").run(
    at,
    at,
  );
  expect(read({ section: "community" }).community?.friendships).toBeNull();
  db.query("UPDATE stats_collection_coverage SET updated_at=?").run(now);
  const result = read({ section: "community" });
  expect(result.community).toMatchObject({
    friendships: 1,
    playersWithFriends: 2,
    playedTogether: 2,
    sampled: 3,
  });
  expect(JSON.stringify(result)).not.toContain("anonym");
});

test("seven completed days exclude today's partial results and compare like weekdays", () => {
  const { current, previous } = queryExplore(
    db,
    ExploreQuerySchema.parse({ range: "7full" }),
    now,
  );
  expect(current).toMatchObject({ from: "2026-03-08", to: "2026-03-14" });
  expect(previous).toMatchObject({ from: "2026-03-01", to: "2026-03-07" });
});
