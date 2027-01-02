import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "vitest";
import samples from "#contracts/ingest-samples.json" with { type: "json" };
import { IngestBatchSchema } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { OWNER_PLAYER_UUID } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { ingestBatchInTransaction } from "@shepherdjerred/storm-stats/server/ingest/batch.ts";
import { initializeSchema } from "@shepherdjerred/storm-stats/server/schema.ts";

const ALICE = "6f1c2a4e-1b2d-4c3e-8f4a-5b6c7d8e9f01";
const BOB = "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d";

let db: Database;
beforeEach(() => {
  db = new Database(":memory:");
  initializeSchema(db);
});

function goal(name: string, leaders: [uuid: string, value: number][]) {
  return {
    id: "lights",
    name,
    kind: "goal",
    total: 140,
    target: 240,
    participants: leaders.length,
    leaders: leaders.map(([uuid, value]) => ({ uuid, name: "Example", value })),
    milestones: [100, 240],
    prizedPlaces: 0,
  };
}

function send(event: Record<string, unknown>) {
  ingestBatchInTransaction(
    db,
    IngestBatchSchema.parse({
      schemaVersion: 3,
      batchId: crypto.randomUUID(),
      serverName: "The Storm",
      sentAt: "2027-03-01T12:00:00.000Z",
      events: [{ eventId: crypto.randomUUID(), ...event }],
      playerSnapshots: [],
      serverSnapshot: null,
      domainSnapshots: null,
    }),
  );
}

function sendResult(occurredAt: string, complete: boolean, activity: unknown) {
  const sample = samples.populated.events.find(
    (event) => event.type === "seasonal_result",
  );
  send({
    ...sample,
    eventId: crypto.randomUUID(),
    occurredAt,
    complete,
    activities: [activity],
  });
}

function stored(): unknown {
  return {
    activities: db
      .query(
        "SELECT name, milestones_json, prized_places FROM seasonal_result_activities",
      )
      .all(),
    players: db
      .query("SELECT player_uuid FROM seasonal_standings ORDER BY value DESC")
      .all(),
  };
}

test("a running event's result is replaced, and a complete one is kept", () => {
  const both = goal("Final", [
    [ALICE, 90],
    [BOB, 50],
  ]);
  const final = {
    activities: [
      { name: "Final", milestones_json: "[100,240]", prized_places: 0 },
    ],
    players: [{ player_uuid: ALICE }, { player_uuid: BOB }],
  };
  sendResult("2026-12-30T12:00:00.000Z", false, goal("Early", [[ALICE, 9]]));
  sendResult("2027-01-02T09:00:00.000Z", true, both);
  expect(stored()).toEqual(final);

  // Sent again after a restart, once the event's configuration has changed.
  sendResult("2027-02-01T12:00:00.000Z", true, goal("Renamed", [[BOB, 50]]));
  sendResult("2027-02-02T12:00:00.000Z", false, goal("Moved", [[BOB, 50]]));
  expect(stored()).toEqual(final);
});

test("a reset after the event removes the player and keeps the totals", () => {
  const both = goal("Final", [
    [ALICE, 90],
    [BOB, 50],
  ]);
  sendResult("2027-01-02T09:00:00.000Z", true, both);
  send({
    type: "player_reset",
    occurredAt: "2027-01-10T12:00:00.000Z",
    playerUuid: ALICE,
  });
  // The game re-sends everything after a reset, now without Alice.
  sendResult("2027-01-10T13:00:00.000Z", true, goal("Final", [[BOB, 50]]));
  expect(stored()).toMatchObject({ players: [{ player_uuid: BOB }] });
  expect(
    db
      .query("SELECT total, participants FROM seasonal_result_activities")
      .get(),
  ).toEqual({ total: 140, participants: 2 });
});

test("excluded accounts have no standing", () => {
  sendResult(
    "2026-12-30T12:00:00.000Z",
    false,
    goal("Lights", [
      [OWNER_PLAYER_UUID, 90],
      [BOB, 50],
    ]),
  );
  expect(stored()).toMatchObject({ players: [{ player_uuid: BOB }] });
});

test("a database from before milestones gains the columns", () => {
  db.run("ALTER TABLE seasonal_result_activities DROP COLUMN milestones_json");
  db.run("ALTER TABLE seasonal_result_activities DROP COLUMN prized_places");
  initializeSchema(db);
  sendResult("2026-12-30T12:00:00.000Z", false, goal("Lights", [[BOB, 50]]));
  expect(stored()).toMatchObject({
    activities: [{ milestones_json: "[100,240]", prized_places: 0 }],
  });
});

test("a database that stopped between the two new columns gets the second", () => {
  db.run("ALTER TABLE seasonal_result_activities DROP COLUMN prized_places");

  initializeSchema(db);
  sendResult("2027-01-01T12:00:00.000Z", false, goal("Lights", [[ALICE, 90]]));

  expect(stored()).toMatchObject({
    activities: [{ name: "Lights", prized_places: 0 }],
  });
});
