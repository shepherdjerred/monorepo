import { afterEach, beforeEach, expect, test } from "vitest";
import type { IngestBatch } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import {
  directorySearch,
  parseDirectoryQuery,
  PlayerDirectoryResponseSchema,
  PlayerDirectorySummarySchema,
  RecentSessionsResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/players-directory.ts";
import {
  openSeededTestApps,
  requestJson,
  basePlayerSnapshot,
} from "@shepherdjerred/storm-stats/server/test-harness.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import {
  directorySql,
  PLAYED_SINCE_SQL,
  queryPlayerDirectory,
  queryPlayerDirectorySummary,
  queryRecentSessions,
} from "./directory.ts";

const NOW = new Date("2026-12-20T20:00:00.000Z");
const RECENT = "2026-12-18T20:00:00.000Z";
const EARLIER = "2026-12-01T20:00:00.000Z";
const BEFORE_RECORDS = "2026-10-01T20:00:00.000Z";

let store = StormStatsStore.open(":memory:");
beforeEach(() => {
  store = StormStatsStore.open(":memory:");
});
afterEach(() => {
  store.close();
});

/** What the game server sends, through the real ingest. */
function send(
  batch: Pick<Partial<IngestBatch>, "events" | "playerSnapshots">,
): void {
  store.ingestBatch({
    schemaVersion: 3,
    batchId: crypto.randomUUID(),
    serverName: "The Storm",
    sentAt: NOW.toISOString(),
    events: [],
    playerSnapshots: [],
    serverSnapshot: null,
    domainSnapshots: null,
    ...batch,
  });
}

/** A new player's visit of `hours` that ended at `endedAt`. */
function play(name: string, endedAt: string, hours = 1) {
  const uuid = crypto.randomUUID();
  visit(uuid, name, endedAt, hours);
  return { uuid, name };
}

function visit(uuid: string, name: string, endedAt: string, hours = 1) {
  const playedMs = hours * 3_600_000;
  send({
    events: [
      {
        type: "session_ended",
        eventId: crypto.randomUUID(),
        occurredAt: endedAt,
        sessionId: crypto.randomUUID(),
        playerUuid: uuid,
        playerName: name,
        startedAt: new Date(Date.parse(endedAt) - playedMs).toISOString(),
        connectedMs: playedMs,
        activeMs: playedMs,
        endReason: "disconnect",
        pingMinMs: null,
        pingAvgMs: null,
        pingMaxMs: null,
      },
    ],
  });
}

const list = (address = "") =>
  store.read((db) =>
    queryPlayerDirectory(
      db,
      parseDirectoryQuery(new URLSearchParams(address)),
      "public",
      NOW,
    ),
  );
const summary = () => store.read((db) => queryPlayerDirectorySummary(db, NOW));
const names = (address = "") => list(address).items.map(({ name }) => name);

test("only named players who have played since records began are listed", () => {
  play("Recent", RECENT);
  play("Old", BEFORE_RECORDS);
  play("Unknown player", RECENT);
  expect(names()).toEqual(["Recent"]);
  expect(PlayerDirectorySummarySchema.parse(summary()).players).toBe(1);
});

test("last seen is the last session, not the last snapshot", () => {
  const away = play("Away", EARLIER);
  play("Here", RECENT);
  send({
    playerSnapshots: [
      {
        ...basePlayerSnapshot(away.uuid, NOW.toISOString()),
        playerName: "Away",
      },
    ],
  });
  expect(names("sort=lastSeen")).toEqual(["Here", "Away"]);
  expect(list("sort=lastSeen").items[1]?.lastSeenAt).toBe(EARLIER);
  expect(summary().playedLastDay).toBe(0);
  visit(away.uuid, "Away", NOW.toISOString());
  expect(summary().playedLastDay).toBe(1);
});

test("recent sessions are the newest visits of named players", () => {
  play("Earlier", EARLIER);
  play("Unknown player", NOW.toISOString());
  play("Later", RECENT);
  const { sessions } = RecentSessionsResponseSchema.parse(
    store.read((db) => queryRecentSessions(db, NOW)),
  );
  expect(sessions.map(({ playerName }) => playerName)).toEqual([
    "Later",
    "Earlier",
  ]);
});

test("search, order and pages come from the address", () => {
  play("Cedar", RECENT, 3);
  play("Aspen", RECENT, 1);
  play("Birch", RECENT, 2);
  expect(names()).toEqual(["Cedar", "Birch", "Aspen"]);
  expect(names("sort=name&dir=asc")).toEqual(["Aspen", "Birch", "Cedar"]);
  expect(names("sortBy=name&sortDir=asc")).toEqual(["Aspen", "Birch", "Cedar"]);
  expect(names("search=ir")).toEqual(["Birch"]);
  expect(names("pageSize=2&page=2")).toEqual(["Aspen"]);
  expect(list("page=99&limit=2")).toMatchObject({ page: 2, total: 3 });
  expect(names("activityGroup=regular")).toEqual([]);
  const groups = list("sort=activityIndex").items.map(
    (entry) => entry.activity?.group,
  );
  expect(groups).toHaveLength(3);
  expect(groups).not.toContain(undefined);
});

test("an address keeps every filter and drops defaults", () => {
  const address =
    "q=a&group=active&platform=bedrock&online=true&town=Sample&sort=crystals&dir=asc&page=3&pageSize=50";
  expect(
    directorySearch(parseDirectoryQuery(new URLSearchParams(address))),
  ).toBe(`?${address}`);
  expect(
    directorySearch(
      parseDirectoryQuery(
        new URLSearchParams("sort=activePlaytime&dir=desc&page=1&group=nope"),
      ),
    ),
  ).toBe("");
});

function plan(sql: string, ...values: string[]): string {
  return store.read((db) =>
    db
      .query<{ detail: string }, string[]>(`EXPLAIN QUERY PLAN ${sql}`)
      .all(...values)
      .map(({ detail }) => detail)
      .join("\n"),
  );
}

test("the reads search sessions by index", () => {
  const directory = plan(directorySql("public"));
  expect(directory).toContain("idx_sessions_player");
  expect(directory).not.toMatch(/SCAN (?:s|played)\b/u);
  const recent = plan(PLAYED_SINCE_SQL, RECENT);
  expect(recent).toContain("idx_sessions_started");
  expect(recent).toContain("idx_sessions_ended");
});

/** Everything about a connection that only staff may read. */
const CONNECTION_KEYS =
  /"(?:staff|countryCode|countryName|lastJoinAddress|bouncesCount)"/u;

test("only the staff listener sends connection details", async () => {
  const seeded = openSeededTestApps(NOW);
  seeded.setRedesignEnabled(true);
  try {
    const path = "/api/v1/player-directory?pageSize=100";
    const staff = PlayerDirectoryResponseSchema.parse(
      await requestJson(seeded.staffApp, path),
    );
    const addresses = staff.items.flatMap(
      ({ staff: details }) => details?.lastJoinAddress ?? [],
    );
    expect(addresses.length).toBeGreaterThan(0);
    expect(staff.items.every((entry) => entry.staff !== undefined)).toBe(true);

    for (const read of [
      path,
      "/api/v1/player-directory/summary",
      "/api/v1/player-directory/sessions",
    ]) {
      const response = await seeded.publicApp.request(read);
      expect(response.status).toBe(200);
      const body = await response.text();
      expect(body).not.toMatch(CONNECTION_KEYS);
      for (const address of addresses) expect(body).not.toContain(address);
    }
    const summaryBody = await seeded.staffApp.request(
      "/api/v1/player-directory/summary",
    );
    expect(await summaryBody.text()).not.toMatch(CONNECTION_KEYS);
  } finally {
    seeded.store.close();
  }
});

test("the public listener has no directory while the redesign is off", async () => {
  const seeded = openSeededTestApps(NOW);
  try {
    const response = await seeded.publicApp.request("/api/v1/player-directory");
    expect(response.status).toBe(404);
  } finally {
    seeded.store.close();
  }
});
