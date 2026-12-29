import { Database } from "bun:sqlite";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  OwnerSocialResponseSchema,
  PlayerHistoryResponseSchema,
} from "@shepherdjerred/storm-stats/shared/player-history.ts";
import { ensureInsightSchema } from "./ingest/insights.ts";
import { MONITOR_BOT_UUIDS } from "./hygiene.ts";
import {
  registerOwnerReads,
  registerPlayerHistory,
} from "./read/player-history.ts";
import { queryOwnerSocial } from "./queries/player-history-social.ts";
import { queryOwnerConnection } from "./queries/owner-connection.ts";
import { queryPlayerHistory } from "./queries/player-history.ts";
import { initializeSchema } from "./schema.ts";
import { loadServerState } from "./player-activity.ts";
import { recentSessionSummaries } from "./queries/players/session-summaries.ts";
import { openSeededTestApps, requestJson } from "./test-harness.ts";
import { toPacificParts } from "./time.ts";

const owner = "20000000-0000-4000-8000-000000000001";
const friend = "10000000-0000-4000-8000-000000000002";
const other = "30000000-0000-4000-8000-000000000003";
const time = "2026-03-08T13:00:00.000Z";
const now = new Date(time);
let db: Database;
let app: Hono;

beforeEach(() => {
  db = new Database(":memory:");
  initializeSchema(db);
  ensureInsightSchema(db);
  for (const [uuid, name] of [
    [owner, "Ash"],
    [friend, "Fern"],
    [other, "Sky"],
  ] as const) {
    db.run(
      "INSERT INTO players (uuid, name, name_lower, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?)",
      [uuid, name, name.toLowerCase(), time, time],
    );
  }
  app = new Hono();
  registerPlayerHistory(
    app,
    {
      getPlayerHistory: (id, filters, current) =>
        queryPlayerHistory(db, id, filters, current.toISOString()),
    },
    () => now,
  );
});

afterEach(() => {
  db.close();
});

function session(uuid: string, start: string, kills = 0) {
  const id = crypto.randomUUID();
  db.run(
    `INSERT INTO sessions (session_id, player_uuid, player_name, started_at, join_address, pvp_kills)
          VALUES (?, ?, 'Name', ?, 'private.test', ?)`,
    [id, uuid, start, kills],
  );
  return id;
}

function visit(
  uuid: string,
  id: string,
  [minute, duration]: [number, number],
  [world, mode]: [string, string] = ["world", "survival"],
) {
  const start = new Date(
    Date.parse("2026-03-08T12:00:00.000Z") + minute * 60_000,
  );
  const end = new Date(start.getTime() + duration * 60_000);
  const { day, dayOfWeek, hour } = toPacificParts(start);
  const ms = duration * 60_000;
  db.run(
    `INSERT INTO session_intervals (event_id, player_uuid, session_id, started_at, ended_at, pacific_day, pacific_dow, pacific_hour, world, mode, connected_ms, active_ms)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      crypto.randomUUID(),
      uuid,
      id,
      start.toISOString(),
      end.toISOString(),
      day,
      dayOfWeek,
      hour,
      world,
      mode,
      ms,
      ms,
    ],
  );
}

const history = "/api/v1/players/ash/history";

test("only the matching session from a fresh roster can be live or promoted", async () => {
  const old = session(owner, "2026-03-07T01:00:00.000Z");
  const start = "2026-03-08T12:00:00.000Z";
  const live = session(owner, start);
  const completed = session(friend, "2026-03-08T12:40:00.000Z");
  db.run("UPDATE sessions SET ongoing=0, ended_at=? WHERE session_id=?", [
    time,
    completed,
  ]);
  const roster = [
    {
      uuid: owner,
      name: "Ash",
      mode: "survival",
      world: "world",
      afk: false,
      pingMs: 42,
      sessionStartedAt: start,
    },
  ];
  db.run(
    "UPDATE server_state SET snapshot_captured_at=?, online_players_json=? WHERE id=1",
    [time, JSON.stringify(roster)],
  );
  const fresh = loadServerState(db, time);
  expect(recentSessionSummaries(db, fresh.onlineByUuid)).toMatchObject([
    { sessionId: live, ongoing: true },
    { sessionId: completed, ongoing: false, endedAt: time },
    { sessionId: old, ongoing: false, endedAt: null },
  ]);
  db.run("UPDATE server_state SET snapshot_captured_at=? WHERE id=1", [start]);
  const stale = loadServerState(db, time);
  expect(recentSessionSummaries(db, stale.onlineByUuid)[0]?.sessionId).toBe(
    completed,
  );
  expect(await requestJson(app, history)).toMatchObject({
    sessions: [
      { sessionId: live, ongoing: false, endedAt: null },
      { sessionId: old, ongoing: false, endedAt: null },
    ],
  });
});

test("public history pages stay stable on timestamp ties and rank bests across all matches", async () => {
  for (let index = 0; index < 32; index += 1) session(owner, time, index);
  session(other, time, 80);
  const first = PlayerHistoryResponseSchema.parse(
    await requestJson(app, history),
  );
  const second = PlayerHistoryResponseSchema.parse(
    await requestJson(app, `${history}?page=2`),
  );
  expect(first.total).toBe(32);
  expect(first.sessions).toHaveLength(25);
  expect(second.sessions).toHaveLength(7);
  expect(second.bestPvpKills).toBe(31);
  const ids = [...first.sessions, ...second.sessions].map(
    (item) => item.sessionId,
  );
  expect(new Set(ids).size).toBe(32);
  expect(ids).toEqual(ids.toSorted());
  const byKills = PlayerHistoryResponseSchema.parse(
    await requestJson(app, `${history}?sort=pvp`),
  );
  expect(byKills.sessions[0]?.pvpKills).toBe(31);
  expect(JSON.stringify(byKills)).not.toContain("private.test");
});

test("dates match Pacific session starts across DST and both filters must match one visit", async () => {
  session(owner, "2026-03-08T07:59:59.999Z");
  const id = session(owner, "2026-03-08T08:00:00.000Z");
  session(owner, "2026-03-09T06:59:59.999Z");
  session(owner, "2026-03-09T07:00:00.000Z");
  visit(owner, id, [10, 8]);
  visit(owner, id, [20, 5], ["creative", "creative"]);
  const dates = `${history}?from=2026-03-08&to=2026-03-08`;
  expect(await requestJson(app, dates)).toMatchObject({ total: 2 });
  expect(
    await requestJson(app, `${dates}&world=creative&mode=creative`),
  ).toMatchObject({ total: 1 });
  expect(
    await requestJson(app, `${dates}&world=creative&mode=survival`),
  ).toMatchObject({ total: 0, bestActiveMs: null });
  expect(await requestJson(app, `${dates}&platform=bedrock`)).toMatchObject({
    total: 0,
  });
  for (const bad of [
    "from=2026-02-29",
    "page=-1",
    "page=0",
    "platform=java&platform=bedrock",
    "country=CA",
    "from=2025-02-01&to=2024-10-01",
    "sort=raw",
  ]) {
    expect(await app.request(`${history}?${bad}`)).toMatchObject({
      status: 400,
    });
  }
  expect(await app.request("/api/v1/players/Nobody/history")).toMatchObject({
    status: 404,
  });
});

test("forum-only data requires a fresh snapshot and clips overlapping visits to the friendship", async () => {
  const path = `/api/owner/social/${owner}`;
  registerOwnerReads(
    app,
    {
      getOwnerSocial: (uuid, date) =>
        queryOwnerSocial(db, uuid, date.toISOString()),
      getOwnerConnection: (uuid, date) => queryOwnerConnection(db, uuid, date),
    },
    () => now,
  );
  expect(await app.request(path)).toMatchObject({ status: 503 });
  db.run("INSERT INTO stats_collection_coverage VALUES ('friends', ?, ?)", [
    time,
    time,
  ]);
  const since = "2026-03-08T12:05:00.000Z";
  db.run("INSERT INTO friendships VALUES (?, ?, ?), (?, ?, ?)", [
    friend,
    owner,
    since,
    owner,
    other,
    since,
  ]);
  for (const bot of MONITOR_BOT_UUIDS) {
    db.run("INSERT INTO friendships VALUES (?, ?, ?)", [
      ...[owner, bot].toSorted(),
      since,
    ]);
  }
  const mine = session(owner, since);
  const theirs = session(friend, since);
  const unrelated = session(other, since);
  visit(owner, mine, [0, 20]);
  visit(friend, theirs, [2, 10]);
  visit(friend, theirs, [9, 5]);
  visit(friend, theirs, [18, 5]);
  visit(other, unrelated, [0, 20], ["creative", "creative"]);
  const response = await app.request(path);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  const data = OwnerSocialResponseSchema.parse(await response.json());
  expect(data.friends).toEqual([
    {
      uuid: friend,
      name: "Fern",
      since,
      sharedMs: 11 * 60_000,
      lastTogether: "2026-03-08T12:20:00.000Z",
    },
    { uuid: other, name: "Sky", since, sharedMs: 0, lastTogether: null },
  ]);
  expect(
    await app.request(path, {
      headers: { origin: "https://stats.ts-mc.net" },
    }),
  ).toMatchObject({ status: 400 });
  db.run("DELETE FROM friendships WHERE player_low = ?", [friend]);
  expect(queryOwnerSocial(db, owner, time)?.friends).toHaveLength(1);
  expect(queryOwnerSocial(db, owner, "2026-03-08T13:10:00.001Z")).toBeNull();
});

test("demo roster and live recent sessions agree exactly", () => {
  const { store } = openSeededTestApps(now);
  try {
    const overview = store.getOverview(now);
    expect(overview.onlinePlayers.length).toBeGreaterThan(0);
    for (const player of overview.onlinePlayers) {
      expect(overview.recentSessions).toContainEqual(
        expect.objectContaining({
          playerUuid: player.uuid,
          ongoing: true,
          startedAt: player.sessionStartedAt,
        }),
      );
    }
  } finally {
    store.close();
  }
});

test("neither user-facing listener serves owner data and the public pause covers histories", async () => {
  const { store, publicApp, staffApp, setPublicEnabled } =
    openSeededTestApps(now);
  try {
    for (const listener of [publicApp, staffApp]) {
      expect(
        await listener.request(`/api/owner/social/${owner}`),
      ).toMatchObject({ status: 404 });
      expect(
        await listener.request(`/api/owner/connection/${owner}`),
      ).toMatchObject({ status: 404 });
      const data = PlayerHistoryResponseSchema.parse(
        await requestJson(
          listener,
          "/api/v1/players/AetherialKite/history?page=2",
        ),
      );
      expect(data.page).toBe(2);
      expect(data.sessions.length).toBeGreaterThan(0);
    }
    setPublicEnabled(false);
    expect(await publicApp.request(history)).toMatchObject({ status: 503 });
  } finally {
    store.close();
  }
});
