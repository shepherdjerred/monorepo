import { Database } from "bun:sqlite";
import { expect, test } from "vitest";
import { ServerHealthSampleSchema } from "@shepherdjerred/storm-stats/shared/health-sample.ts";
import { buildDemoHealthSnapshot } from "@shepherdjerred/storm-stats/server/demo/domains-world.ts";
import { applyServerHealthSample } from "@shepherdjerred/storm-stats/server/ingest/health-samples.ts";
import { initializeSchema } from "@shepherdjerred/storm-stats/server/schema.ts";
import { OWNER_PLAYER_UUID } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import {
  openSeededTestApps,
  requestJson,
} from "@shepherdjerred/storm-stats/server/test-harness.ts";
import { queryServerHealthSample } from "./server-health.ts";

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
    "INSERT INTO players (uuid,name,name_lower,first_seen_at,last_seen_at) VALUES (?, 'Sky', 'sky', ?, ?)",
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
      queryServerHealthSample(db, time),
    );
    expect(result).toMatchObject({
      sample: { capturedAt: time, worlds: sample.worlds },
      sessions: 3,
      measuredSessions: 2,
      highLatencySessions: 1,
      pingP50: 50,
      pingP95: 200,
      pingP99: 200,
      endings: { disconnected: 1, timedOut: 1, shutdown: 0, other: 1 },
    });
    expect(JSON.stringify(result)).not.toMatch(/Sky|kick|uuid|session_id/u);
  } finally {
    db.close();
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
