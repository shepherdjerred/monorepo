import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "vitest";
import { IngestBatchSchema } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { ingestBatchInTransaction } from "@shepherdjerred/storm-stats/server/ingest/batch.ts";
import { initializeSchema } from "@shepherdjerred/storm-stats/server/schema.ts";

const ALICE = "7d2e3f4a-5b6c-4d7e-8f90-a1b2c3d4e5f6";
const BOB = "0a9b8c7d-6e5f-4a3b-9c2d-1e0f9a8b7c6d";
const NPC = "0a9b8c7d-6e5f-2a3b-9c2d-1e0f9a8b7c6d";
const MATCH = "55555555-5555-4666-8777-000000000001";

let db: Database;
beforeEach(() => {
  db = new Database(":memory:");
  initializeSchema(db);
});

function player(playerUuid: string | null) {
  return { playerUuid };
}

function kill(sequence: number, overrides: Record<string, unknown> = {}) {
  return {
    matchId: MATCH,
    sequence,
    at: `2026-12-09T12:0${String(sequence)}:00.000Z`,
    killer: player(ALICE),
    victim: player(BOB),
    killerKit: "longbow",
    cause: "Shot",
    ...overrides,
  };
}

function batch(event: Record<string, unknown>) {
  return {
    schemaVersion: 3,
    batchId: crypto.randomUUID(),
    serverName: "The Storm",
    sentAt: "2026-12-09T13:00:00.000Z",
    events: [
      {
        eventId: crypto.randomUUID(),
        occurredAt: "2026-12-09T13:00:00.000Z",
        ...event,
      },
    ],
    playerSnapshots: [],
    serverSnapshot: null,
    domainSnapshots: null,
  };
}

function send(event: Record<string, unknown>) {
  ingestBatchInTransaction(db, IngestBatchSchema.parse(batch(event)));
}

function stored(): unknown[] {
  return db
    .query(
      "SELECT sequence, killer_kind, killer_uuid, victim_uuid FROM rwf_kills ORDER BY sequence",
    )
    .all();
}

test("tells players, bots and nobody apart, and stores a kill once", () => {
  const kills = [
    kill(1),
    kill(2, { killer: player(null) }),
    kill(3, { victim: player(null) }),
    kill(4, { killer: null, killerKit: null, cause: "Fall" }),
  ];
  send({ type: "rwf_kills", kills });
  send({ type: "rwf_kills", kills });
  expect(stored()).toEqual([
    {
      sequence: 1,
      killer_kind: "player",
      killer_uuid: ALICE,
      victim_uuid: BOB,
    },
    { sequence: 2, killer_kind: "bot", killer_uuid: null, victim_uuid: BOB },
    {
      sequence: 3,
      killer_kind: "player",
      killer_uuid: ALICE,
      victim_uuid: null,
    },
    { sequence: 4, killer_kind: "none", killer_uuid: null, victim_uuid: BOB },
  ]);
});

test("a reset removes both sides of a player's kills but not later ones", () => {
  const kills = [
    kill(1),
    kill(2, { killer: player(BOB), victim: player(ALICE) }),
    kill(3, { killer: player(BOB), victim: player(null) }),
    kill(6),
  ];
  const reset = {
    type: "player_reset",
    occurredAt: "2026-12-09T12:05:00.000Z",
    playerUuid: ALICE,
  };
  send({ type: "rwf_kills", kills });
  send(reset);
  const kept = [
    { sequence: 3, killer_kind: "player", killer_uuid: BOB, victim_uuid: null },
    {
      sequence: 6,
      killer_kind: "player",
      killer_uuid: ALICE,
      victim_uuid: BOB,
    },
  ];
  expect(stored()).toEqual(kept);
  // Read before the reset, delivered after it.
  send({ type: "rwf_kills", kills });
  expect(stored()).toEqual(kept);
});

test("leaves out a kill that names an excluded account", () => {
  send({ type: "rwf_kills", kills: [kill(1, { victim: player(NPC) })] });
  expect(stored()).toEqual([]);
});

test("refuses a place", () => {
  for (const place of [{ x: 1 }, { y: 64 }, { z: 1 }, { distance: 12 }]) {
    const event = { type: "rwf_kills", kills: [kill(1, place)] };
    expect(IngestBatchSchema.safeParse(batch(event)).success).toBe(false);
  }
});
