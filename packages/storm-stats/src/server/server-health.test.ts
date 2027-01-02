import { Database } from "bun:sqlite";
import { expect, test } from "vitest";
import { ServerHealthResponseSchema } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  ConnectionHistorySchema,
  ServerHealthSampleSchema,
} from "@shepherdjerred/storm-stats/shared/health-sample.ts";
import { buildDemoHealthSnapshot } from "@shepherdjerred/storm-stats/server/demo/domains-world.ts";
import { applyServerHealthSample } from "@shepherdjerred/storm-stats/server/ingest/health-samples.ts";
import { initializeSchema } from "@shepherdjerred/storm-stats/server/schema.ts";
import { OWNER_PLAYER_UUID } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { createPublicApp } from "@shepherdjerred/storm-stats/server/app.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { DAY_MS, HOUR_MS } from "@shepherdjerred/storm-stats/server/time.ts";
import {
  createTestSkinTextures,
  openSeededTestApps,
  requestJson,
} from "@shepherdjerred/storm-stats/server/test-harness.ts";
import {
  queryServerHealth,
  queryServerHealthSample,
} from "./queries/server-health.ts";

const time = "2026-11-22T20:00:00.000Z";
const start = "2026-11-22T19:59:00.000Z";

function addSession(
  db: Database,
  pings: (number | null)[],
  ending: string,
  uuid: string = crypto.randomUUID(),
) {
  const id = crypto.randomUUID();
  db.run(
    "INSERT OR IGNORE INTO players (uuid,name,name_lower,first_seen_at,last_seen_at) VALUES (?, 'Sky', 'sky', ?, ?)",
    [uuid, start, time],
  );
  db.run(
    `INSERT INTO sessions (session_id,player_uuid,player_name,started_at,ended_at,ongoing,end_reason)
          VALUES (?, ?, 'Sky', ?, ?, 0, ?)`,
    [id, uuid, start, time, ending],
  );
  for (const ping of pings) {
    db.run(
      `INSERT INTO session_intervals (event_id,player_uuid,session_id,started_at,ended_at,pacific_day,pacific_dow,pacific_hour,world,mode,connected_ms,active_ms,ping_ms)
            VALUES (?, ?, ?, ?, ?, '2026-11-22', 6, 11, 'world', 'survival', 60000, 60000, ?)`,
      [crypto.randomUUID(), uuid, id, start, time, ping],
    );
  }
}

test("pin detail is exact, public, weighted by measured session and isolated from synthetic activity", () => {
  const db = new Database(":memory:");
  try {
    initializeSchema(db);
    const sample = buildDemoHealthSnapshot(
      Date.parse(time),
      4,
      () => 0.5,
      true,
    );
    applyServerHealthSample(db, time, 4, sample);
    expect(queryServerHealthSample(db, start)).toBeNull();
    expect(queryServerHealthSample(db, time)).toMatchObject({
      sessions: 0,
      pingP95: null,
    });
    addSession(db, [10, 90], "disconnect");
    addSession(db, [200], "timeout");
    addSession(db, [null], "kick");
    addSession(db, [3000], "shutdown", OWNER_PLAYER_UUID);
    const result = ServerHealthSampleSchema.parse(
      queryServerHealthSample(db, time, "staff"),
    );
    expect(result).toMatchObject({
      sample: { capturedAt: time, worlds: sample.worlds },
      sessions: 3,
      measuredSessions: 2,
      highLatencySessions: 1,
      pingP50: 50,
      pingP95: 200,
      pingP99: 200,
      pingMax: 200,
      timedOutPlayers: 1,
      endings: { disconnected: 1, timedOut: 1, shutdown: 0, other: 1 },
    });
    expect(JSON.stringify(result)).not.toMatch(/Sky|kick|uuid|session_id/u);
  } finally {
    db.close();
  }
});

test("connection periods count repeated timeouts once per player and include unmeasured endings", () => {
  const db = new Database(":memory:");
  try {
    initializeSchema(db);
    const affected = crypto.randomUUID();
    expect(queryServerHealth(db, "30d", time).connections).toEqual({
      bucketMinutes: 120,
      timeouts: 0,
      timedOutPlayers: 0,
      buckets: [],
    });
    addSession(db, [300, 900], "timeout", affected);
    addSession(db, [300], "timeout", affected);
    addSession(db, [null, 0, 8100], "erroneous_state");
    db.run(
      "UPDATE session_intervals SET connected_ms = 0 WHERE ping_ms = 8100",
    );
    addSession(db, [100], "disconnect");
    addSession(db, [], "timeout");
    addSession(db, [5000], "timeout", OWNER_PLAYER_UUID);
    const health = buildDemoHealthSnapshot(
      Date.parse(time),
      4,
      () => 0.5,
      true,
    );
    applyServerHealthSample(db, start, 4, { ...health, tps1m: 18 });
    const next = "2026-11-22T20:01:00.000Z";
    applyServerHealthSample(db, next, 4, health);
    const result = ConnectionHistorySchema.parse(
      queryServerHealth(db, "24h", next).connections,
    );
    expect(result).toEqual({
      bucketMinutes: 5,
      timeouts: 3,
      timedOutPlayers: 2,
      buckets: [
        {
          startedAt: "2026-11-22T19:55:00.000Z",
          endedAt: time,
          players: 4,
          measuredPlayers: 2,
          pingP50: 100,
          pingP95: 500,
          pingMax: 900,
          minTps: 18,
          timeouts: 3,
          timedOutPlayers: 2,
          inspectAt: next,
        },
      ],
    });
    expect(queryServerHealthSample(db, next)).toMatchObject({
      timedOutPlayers: 2,
      endings: { timedOut: 3 },
    });
  } finally {
    db.close();
  }
});

test("adjacent periods share affected players without duplicating totals or inventing missing samples", () => {
  const db = new Database(":memory:");
  try {
    initializeSchema(db);
    const affected = crypto.randomUUID();
    addSession(db, [], "timeout", affected);
    db.run("UPDATE sessions SET ended_at = ?", ["2026-11-22T20:00:00.001Z"]);
    addSession(db, [], "timeout", affected);
    const later = "2026-11-22T20:10:00.000Z";
    applyServerHealthSample(
      db,
      later,
      0,
      buildDemoHealthSnapshot(Date.parse(later), 0, () => 0.5, true),
    );
    const { connections } = queryServerHealth(db, "7d", later);
    expect(connections).toMatchObject({
      bucketMinutes: 30,
      timeouts: 2,
      timedOutPlayers: 1,
      buckets: [
        { endedAt: time, timeouts: 1, timedOutPlayers: 1, minTps: null },
        { startedAt: time, endedAt: later, timeouts: 1, timedOutPlayers: 1 },
      ],
    });
    for (const bucket of connections.buckets) {
      expect(bucket).toMatchObject({
        inspectAt: null,
        players: 1,
        measuredPlayers: 0,
        pingP50: null,
        pingP95: null,
        pingMax: null,
      });
    }
  } finally {
    db.close();
  }
});

test("a full rolling 30-day response includes both partial two-hour periods", async () => {
  const now = new Date("2026-11-22T21:00:00.000Z");
  const since = now.getTime() - 30 * DAY_MS;
  const store = StormStatsStore.open(":memory:");
  try {
    const publicApp = createPublicApp({
      store,
      skinTextures: createTestSkinTextures(store),
      publicEnabled: () => Promise.resolve(true),
      now: () => now,
    });
    const playerUuid = crypto.randomUUID();
    for (let day = since; day < now.getTime(); day += DAY_MS) {
      store.ingestBatch({
        schemaVersion: 3,
        batchId: crypto.randomUUID(),
        serverName: "Test",
        sentAt: new Date(day + DAY_MS).toISOString(),
        events: Array.from({ length: 24 }, (_, hour) => {
          const ended = day + (hour + 1) * HOUR_MS;
          return {
            type: "session_ended",
            eventId: crypto.randomUUID(),
            sessionId: crypto.randomUUID(),
            playerUuid,
            playerName: "Sky",
            startedAt: new Date(ended - 60_000).toISOString(),
            occurredAt: new Date(ended).toISOString(),
            connectedMs: 60_000,
            activeMs: 60_000,
            endReason: "timeout",
            pingMinMs: null,
            pingAvgMs: null,
            pingMaxMs: null,
          };
        }),
        playerSnapshots: [],
        serverSnapshot: null,
        domainSnapshots: null,
      });
    }
    const { connections } = ServerHealthResponseSchema.parse(
      await requestJson(publicApp, "/api/v1/server-health?window=30d"),
    );
    expect(connections.bucketMinutes).toBe(120);
    expect(connections.buckets).toHaveLength(361);
    expect(connections.buckets[0]).toMatchObject({
      startedAt: new Date(since).toISOString(),
      timeouts: 1,
    });
    expect(connections.buckets.at(-1)).toMatchObject({
      endedAt: now.toISOString(),
      timeouts: 1,
    });
  } finally {
    store.close();
  }
});

test("health sample endpoint validates timestamps and respects the public pause", async () => {
  const { store, publicApp, setPublicEnabled } = openSeededTestApps(
    new Date(time),
  );
  const path = "/api/v1/server-health/sample";
  try {
    expect(await publicApp.request(path)).toMatchObject({ status: 400 });
    const href = `${path}?at=${encodeURIComponent(time)}`;
    const result = ServerHealthSampleSchema.parse(
      await requestJson(publicApp, href),
    );
    expect(result.sample.capturedAt).toBe(time);
    setPublicEnabled(false);
    expect(await publicApp.request(href)).toMatchObject({ status: 503 });
  } finally {
    store.close();
  }
});

test.each([
  [4, false],
  [5, true],
])(
  "with %i players online, the public is told where they are: %s",
  async (online, told) => {
    const { store, publicApp, staffApp, setRedesignEnabled } =
      openSeededTestApps(new Date(time));
    setRedesignEnabled(true);
    const at = "2026-11-22T19:59:30.000Z";
    store.read((db) => {
      db.run("DELETE FROM server_health_samples");
      applyServerHealthSample(
        db,
        at,
        online,
        buildDemoHealthSnapshot(Date.parse(at), online, () => 0.5, true),
      );
    });
    for (const [app, sees] of [
      [publicApp, told],
      [staffApp, true],
    ] as const) {
      const health = ServerHealthResponseSchema.parse(
        await requestJson(app, "/api/v1/server-health"),
      );
      const moment = ServerHealthSampleSchema.parse(
        await requestJson(app, `/api/v1/server-health/sample?at=${at}`),
      );
      expect(moment.onlinePlayers).toBe(online);
      for (const detail of [health.latest, moment.sample]) {
        if (detail === null) throw new Error("Missing the reading");
        expect(detail.worlds.length > 0).toBe(sees);
        expect(detail.activeRwfMatches !== undefined).toBe(sees);
        expect(detail.activeArenaRuns !== undefined).toBe(sees);
        expect(detail.activeBots).toBeDefined();
      }
    }
    store.close();
  },
);

test("the public gets no ping figure measured from one player", () => {
  const db = new Database(":memory:");
  try {
    initializeSchema(db);
    const player = crypto.randomUUID();
    addSession(db, [250], "disconnect", player);
    addSession(db, [350], "disconnect", player);
    applyServerHealthSample(
      db,
      time,
      1,
      buildDemoHealthSnapshot(Date.parse(time), 1, () => 0.5, true),
    );
    const none = { pingP50: null, pingP95: null, pingMax: null };
    expect(queryServerHealthSample(db, time)).toMatchObject({
      ...none,
      pingP99: null,
      highLatencySessions: null,
      measuredSessions: 2,
    });
    const [hidden] = queryServerHealth(db, "24h", time).connections.buckets;
    expect(hidden).toMatchObject({ ...none, measuredPlayers: 1 });
    const staff = queryServerHealth(db, "24h", time, "staff").connections;
    expect(staff.buckets[0]).toMatchObject({ pingP50: 300, pingMax: 350 });
    expect(queryServerHealthSample(db, time, "staff")).toMatchObject({
      highLatencySessions: 2,
      pingMax: 350,
    });
  } finally {
    db.close();
  }
});
