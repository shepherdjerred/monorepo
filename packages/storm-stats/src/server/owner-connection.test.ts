import { Database } from "bun:sqlite";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, test } from "vitest";
import {
  OWNER_VISIT_LIMIT,
  OwnerConnectionResponseSchema,
} from "@shepherdjerred/storm-stats/shared/owner-connection.ts";
import { buildDemoHealthSnapshot } from "./demo/domains-world.ts";
import { OWNER_PLAYER_UUID } from "./hygiene.ts";
import { applyServerHealthSample } from "./ingest/health-samples.ts";
import { queryOwnerConnection } from "./queries/owner-connection.ts";
import { registerOwnerReads } from "./read/player-history.ts";
import { initializeSchema } from "./schema.ts";
import { initializeConnectionDiagnostics } from "./connection/reports.ts";

const now = new Date("2026-12-28T20:20:00.000Z");
const owner = "20000000-0000-4000-8000-000000000001";
const peer = "30000000-0000-4000-8000-000000000002";
const time = (seconds: number) =>
  new Date(now.getTime() + seconds * 1000).toISOString();
let db: Database;

beforeEach(() => {
  db = new Database(":memory:");
  initializeSchema(db);
  initializeConnectionDiagnostics(db);
});
afterEach(() => {
  db.close();
});

function session(
  uuid: string,
  start = -120,
  end: number | null = 0,
  [reason, platform]: [string, string] = ["disconnect", "java"],
) {
  const id = crypto.randomUUID();
  db.run(
    "INSERT OR IGNORE INTO players (uuid,name,name_lower,first_seen_at,last_seen_at) VALUES (?, 'Sky', 'sky', ?, ?)",
    [uuid, time(start), time(0)],
  );
  db.run(
    `INSERT INTO sessions (session_id,player_uuid,player_name,started_at,ended_at,ongoing,end_reason,platform,connected_ms,join_address)
     VALUES (?, ?, 'Sky', ?, ?, ?, ?, ?, ?, 'private.test')`,
    [
      id,
      uuid,
      time(start),
      end === null ? null : time(end),
      Number(end === null),
      reason,
      platform,
      ((end ?? 0) - start) * 1000,
    ],
  );
  return id;
}

function record(
  uuid: string,
  id: string,
  ping: number | null,
  [from, to]: [number, number] = [-100, -50],
) {
  db.run(
    `INSERT INTO session_intervals (event_id,player_uuid,session_id,started_at,ended_at,pacific_day,pacific_dow,pacific_hour,world,mode,connected_ms,active_ms,ping_ms)
     VALUES (?, ?, ?, ?, ?, '2026-12-28', 1, 12, 'world', 'survival', ?, 0, ?)`,
    [
      crypto.randomUUID(),
      uuid,
      id,
      time(from),
      time(to),
      (to - from) * 1000,
      ping,
    ],
  );
}

test("forum requests return only that owner's sessions and report references, never raw or cross-linked records", async () => {
  const mine = session(owner, -180, -142, ["timeout", "java"]);
  const next = session(owner, -100);
  const theirs = session(peer);
  record(peer, theirs, 523);
  record(peer, mine, 524, [-180, -145]);
  record(owner, mine, 94, [-175, -172]);
  record(owner, mine, 90, [-180, -175]);
  for (const [uuid, id, code] of [
    [owner, mine, "01234567ABCD"],
    [peer, theirs, "FFFFFFFFFFFF"],
    [peer, next, "BBBBBBBBBBBB"],
  ] as const) {
    db.run(
      `INSERT INTO connection_diagnostics (event_id,code,occurred_at,player_uuid,session_id,player_name,samples_json)
       VALUES (?, ?, ?, ?, ?, 'HiddenName', '[]')`,
      [crypto.randomUUID(), code, time(-142), uuid, id],
    );
  }
  const app = new Hono();
  registerOwnerReads(
    app,
    {
      getOwnerConnection: (uuid, at) => queryOwnerConnection(db, uuid, at),
      getOwnerSocial: () => null,
    },
    () => now,
  );
  const path = "/api/owner/connection/" + owner;
  const result = await app.request(path);
  expect(result.status).toBe(200);
  expect(result.headers.get("cache-control")).toBe("private, no-store");
  const data = OwnerConnectionResponseSchema.parse(await result.json());
  expect(data.visits).toMatchObject([
    {
      sessionId: next,
      outcome: "disconnect",
      recordedCount: 0,
      lastReading: null,
      reportCode: null,
    },
    {
      sessionId: mine,
      outcome: "timeout",
      recordedCount: 2,
      connectedMs: 38_000,
      firstReading: { recordedAt: time(-175), pingMs: 90 },
      lastReading: { recordedAt: time(-172), pingMs: 94 },
      medianPingMs: 92,
      reportCode: "01234567ABCD",
    },
  ]);
  expect(JSON.stringify(data)).not.toMatch(
    /private.test|FFFFFFFFFFFF|BBBBBBBBBBBB|HiddenName|samples|joinAddress/u,
  );
  for (const response of [
    await app.request(path + "?sessionId=" + theirs),
    await app.request("/api/owner/connection/invalid"),
    await app.request(path, { headers: { Origin: "https://stats.ts-mc.net" } }),
  ]) {
    expect(response.status).toBe(400);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  }
  const unsupported = await app.request("/api/owner/network/" + owner);
  expect(unsupported.status).toBe(404);
});

test("the comparison needs five eligible other players, each weighted once across reconnects", () => {
  const mine = session(owner);
  record(owner, mine, 200);
  record(owner, mine, 0, [-50, 0]);
  record(owner, mine, 999, [-5, -5]);
  record(owner, mine, null);
  const first = session(peer, -180, -90, ["timeout", "java"]);
  record(peer, first, 10, [-150, -120]);
  record(peer, session(peer, -89), 90, [-80, -70]);
  for (const ping of [60, 70, 80]) {
    const uuid = crypto.randomUUID();
    record(uuid, session(uuid), ping);
  }
  record(OWNER_PLAYER_UUID, session(OWNER_PLAYER_UUID), 800);
  const bedrock = crypto.randomUUID();
  record(bedrock, session(bedrock, -120, 0, ["timeout", "bedrock"]), 888);
  const unmeasured = crypto.randomUUID();
  const id = session(unmeasured, -600);
  record(unmeasured, id, 10, [-500, -450]);
  record(unmeasured, id, 10, [-50, -50]);
  record(unmeasured, id, 0);
  record(unmeasured, id, null);
  const read = () => queryOwnerConnection(db, owner, now).visits[0];
  expect(read()).toMatchObject({
    recordedCount: 2,
    lastReading: { pingMs: 0 },
    medianPingMs: 200,
    peerComparison: null,
    tickSample: null,
  });
  const fifth = crypto.randomUUID();
  record(fifth, session(fifth), 40);
  const sample = buildDemoHealthSnapshot(now.getTime(), 6, () => 0.5, true);
  applyServerHealthSample(db, time(-1), 6, sample);
  applyServerHealthSample(db, time(1), 6, sample);
  expect(read()).toMatchObject({
    peerComparison: { players: 5, medianPingMs: 60, timeoutObserved: true },
    tickSample: { capturedAt: time(-1) },
  });
});

test("an unmatched ongoing visit stays unknown, and the response is bounded", () => {
  expect(queryOwnerConnection(db, owner, now).visits).toEqual([]);
  for (let minute = 1; minute <= OWNER_VISIT_LIMIT; minute += 1) {
    session(owner, -minute * 60, -minute * 60 + 20);
  }
  const orphan = session(owner, -30, null);
  const { visits } = OwnerConnectionResponseSchema.parse(
    queryOwnerConnection(db, owner, now),
  );
  expect(visits).toHaveLength(OWNER_VISIT_LIMIT);
  expect(visits[0]).toMatchObject({
    sessionId: orphan,
    outcome: "unknown",
    comparedAt: null,
  });
});
