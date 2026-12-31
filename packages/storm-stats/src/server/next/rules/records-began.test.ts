import { afterEach, beforeEach, expect, test } from "vitest";
import type { IngestBatch } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { basePlayerSnapshot } from "@shepherdjerred/storm-stats/server/test-harness.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import { countedPlayers, namedPlayers, topPlayers } from "./rankings.ts";
import {
  playedSinceRecordsBegan,
  RECORDS_BEGAN_AT,
  RECORDS_BEGAN_DAY,
} from "./records-began.ts";

const JUST_BEFORE = new Date(Date.parse(RECORDS_BEGAN_AT) - 1).toISOString();
const LONG_BEFORE = "2026-03-01T20:00:00.000Z";
const LATER = "2026-12-20T20:00:00.000Z";

let store = StormStatsStore.open(":memory:");
let sequence = 0;
beforeEach(() => {
  store = StormStatsStore.open(":memory:");
  sequence = 0;
});
afterEach(() => {
  store.close();
});

function nextId(prefix: string): string {
  sequence += 1;
  return `${prefix}-0000-4000-8000-${String(sequence).padStart(12, "0")}`;
}

/** What the game server sends, through the real ingest. */
function send(batch: Partial<IngestBatch>): void {
  store.ingestBatch({
    schemaVersion: 3,
    batchId: nextId("ba7cba7c"),
    serverName: "The Storm",
    sentAt: LATER,
    events: [],
    playerSnapshots: [],
    serverSnapshot: null,
    domainSnapshots: null,
    ...batch,
  });
}

function addPlayer(name: string) {
  return { uuid: nextId("aaaaaaaa"), name };
}
type Player = ReturnType<typeof addPlayer>;

function play({ uuid, name }: Player, startedAt: string, endedAt: string) {
  send({
    events: [
      {
        type: "session_ended",
        eventId: nextId("e0e0e0e0"),
        occurredAt: endedAt,
        sessionId: nextId("5e5e5e5e"),
        playerUuid: uuid,
        playerName: name,
        startedAt,
        connectedMs: 60_000,
        activeMs: 60_000,
        endReason: "disconnect",
        pingMinMs: null,
        pingAvgMs: null,
        pingMaxMs: null,
      },
    ],
  });
}

const listed = () =>
  store.read((db) =>
    db
      .query<{ name: string }, []>(
        `SELECT p.name FROM players p
         WHERE ${playedSinceRecordsBegan("p.uuid")} ORDER BY p.name`,
      )
      .all()
      .map(({ name }) => name),
  );

test("records begin at midnight Pacific", () => {
  expect(toPacificDay(RECORDS_BEGAN_AT)).toBe(RECORDS_BEGAN_DAY);
  expect(toPacificDay(JUST_BEFORE)).toBe("2026-11-24");

  play(addPlayer("LeftBefore"), LONG_BEFORE, JUST_BEFORE);
  play(addPlayer("LeftAtMidnight"), JUST_BEFORE, RECORDS_BEGAN_AT);
  play(addPlayer("JoinedAtMidnight"), RECORDS_BEGAN_AT, LATER);
  expect(listed()).toEqual(["JoinedAtMidnight", "LeftAtMidnight"]);
});

test("someone who returned is listed again", () => {
  const player = addPlayer("Returned");
  play(player, LONG_BEFORE, LONG_BEFORE);
  expect(listed()).toEqual([]);
  play(player, LATER, LATER);
  expect(listed()).toEqual(["Returned"]);
});

test("a session still open since then counts", () => {
  const { uuid, name } = addPlayer("Online");
  send({
    events: [
      {
        type: "session_started",
        eventId: nextId("e0e0e0e0"),
        occurredAt: LATER,
        sessionId: nextId("5e5e5e5e"),
        playerUuid: uuid,
        playerName: name,
        firstSeenAt: LATER,
        platform: "java",
        clientVersion: "26.3",
        clientBrand: null,
        joinAddress: null,
        countryCode: null,
        countryName: null,
      },
    ],
  });
  expect(listed()).toEqual(["Online"]);
});

test("a snapshot of an away player moves last seen, but isn't play", () => {
  const player = addPlayer("Away");
  play(player, LONG_BEFORE, JUST_BEFORE);
  send({ playerSnapshots: [basePlayerSnapshot(player.uuid, LATER)] });
  const seen = store.read((db) =>
    db.query("SELECT last_seen_at FROM players").all(),
  );
  expect(seen).toEqual([{ last_seen_at: LATER }]);
  expect(listed()).toEqual([]);
});

test("a ranking leaves out who hasn't played, before the cut", () => {
  const away = addPlayer("Away");
  const first = addPlayer("First");
  const second = addPlayer("Second");
  const third = addPlayer("Third");
  play(away, LONG_BEFORE, JUST_BEFORE);
  for (const player of [first, second, third]) play(player, LATER, LATER);
  const rows = [away, first, second, third];
  expect(store.read((db) => topPlayers(db, rows, 2))).toEqual([first, second]);
  // Totals and a player's own page keep them.
  expect(countedPlayers(rows)).toEqual(rows);
  expect(namedPlayers([away])).toEqual([away]);
});
