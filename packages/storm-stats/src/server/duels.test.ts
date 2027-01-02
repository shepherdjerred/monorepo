import { Database } from "bun:sqlite";
import { expect, test } from "vitest";
import {
  DuelEventSchema,
  DuelBoardSchema,
  type DuelEvent,
} from "@shepherdjerred/storm-stats/shared/ingest/duels.ts";
import { initializeSchema } from "#src/server/schema.ts";
import { applyPlayerReset } from "#src/server/details/player-reset.ts";
import {
  queryDuels,
  queryDuelMoments,
} from "#src/server/queries/games/duels.ts";
import { ingestBatchInTransaction } from "./ingest/batch.ts";
import { applyDuel } from "./ingest/duels.ts";
import { openSeededTestApps, requestJson } from "./test-harness.ts";
import { IngestBatchSchema } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { INGEST_CONTRACT } from "@shepherdjerred/storm-stats/shared/contract.ts";

const first = "a0000000-0000-4000-8000-000000000001";
const other = "b0000000-0000-4000-8000-000000000002";
const at = "2026-12-25T20:00:00.000Z";
const entry: DuelEvent = {
  type: "duel_match_completed",
  eventId: crypto.randomUUID(),
  occurredAt: at,
  match: {
    court: "the-pit",
    format: "1v1",
    gear: "fair",
    kit: "sword",
    host: first,
    startedAt: Date.parse(at) - 30_000,
    durationMs: 30_000,
    winner: "red",
    red: 1,
    blue: 0,
    reason: "win",
    rules: { wins: "1", visibility: "public" },
    spectators: 3,
    peakSpectators: 2,
    players: [
      {
        uuid: first,
        name: "Sample_Ada",
        team: "red",
        stats: { kills: 1, damageDealt: 20, damage_iron_sword: 20 },
      },
      { uuid: other, name: "Sample_Bob", team: "blue", stats: { deaths: 1 } },
    ],
    rounds: [{ round: 1, winner: "red", durationMs: 30_000 }],
    events: [
      {
        actor: first,
        target: other,
        kind: "hit",
        round: 1,
        ms: 27_000,
        value: 7,
        item: "iron_sword",
        x: 0,
        z: 0,
      },
    ],
  },
};
test("replays are stable, opponents and equipment filter results, resets clear the timeline", () => {
  const db = new Database(":memory:");
  try {
    initializeSchema(db);
    const batch = {
      schemaVersion: 3 as const,
      batchId: crypto.randomUUID(),
      serverName: "The Storm",
      sentAt: at,
      events: [DuelEventSchema.parse(entry)],
      playerSnapshots: [],
      serverSnapshot: null,
      domainSnapshots: null,
    };
    expect(ingestBatchInTransaction(db, batch).acceptedEvents).toBe(1);
    expect(ingestBatchInTransaction(db, batch).duplicateEvents).toBe(1);
    const board = DuelBoardSchema.parse(
      queryDuels(db, { page: 1, player: first, opponent: other }),
    );
    expect(board.matches).toBe(1);
    expect(board.heat[0]?.cells[31]).toBe(1);
    expect(board.weapons).toEqual([{ name: "iron_sword", damage: 20 }]);
    expect(board.kits[0]?.wins).toBe(1);
    expect(queryDuels(db, { page: 1, gear: "byo" }).matches).toBe(0);
    expect(queryDuelMoments(db, entry.eventId)).toEqual(entry.match.events);
    applyPlayerReset(db, other, at);
    applyDuel(db, { ...entry, eventId: crypto.randomUUID() });
    expect(queryDuels(db, { page: 1 }).matches).toBe(0);
    expect(queryDuelMoments(db, entry.eventId)).toBeNull();
  } finally {
    db.close();
  }
});

test("the public API counts opponents across 2v2 matches and omits timelines until requested", async () => {
  expect(Object.keys(DuelEventSchema.shape)).toEqual(
    INGEST_CONTRACT.eventFields.duel_match_completed,
  );
  const { publicApp, store } = openSeededTestApps(new Date(at));
  const teammate = crypto.randomUUID();
  const players = [
    ...entry.match.players,
    { uuid: teammate, name: "Sample_Cam", team: "red", stats: {} },
    { uuid: crypto.randomUUID(), name: "Sample_Dee", team: "blue", stats: {} },
  ];
  const api = "/api/v1/minigames/duels";
  try {
    store.ingestBatch(
      IngestBatchSchema.parse({
        schemaVersion: 3,
        batchId: crypto.randomUUID(),
        serverName: "The Storm",
        sentAt: at,
        playerSnapshots: [],
        serverSnapshot: null,
        domainSnapshots: null,
        events: [
          ...players.map((p) => ({
            type: "session_started",
            eventId: crypto.randomUUID(),
            sessionId: crypto.randomUUID(),
            occurredAt: at,
            playerUuid: p.uuid,
            playerName: p.name,
            firstSeenAt: at,
            platform: "java",
            clientVersion: "1.21",
            clientBrand: null,
            joinAddress: null,
            countryCode: null,
            countryName: null,
          })),
          { ...entry, match: { ...entry.match, players, format: "2v2" } },
        ],
      }),
    );
    const board = DuelBoardSchema.parse(
      await requestJson(
        publicApp,
        api + "?player=" + first + "&opponent=" + other,
      ),
    );
    expect(board.players).toHaveLength(4);
    expect(board.players.find((p) => p.uuid === first)?.wins).toBe(1);
    expect(board.history[0]).not.toHaveProperty("events");
    expect(
      await requestJson(
        publicApp,
        api + "?player=" + first + "&opponent=" + teammate,
      ),
    ).toMatchObject({ matches: 0 });
    expect(
      await requestJson(publicApp, api + "/" + entry.eventId + "/events"),
    ).toEqual(entry.match.events);
    const invalid = await publicApp.request(api + "?page=-1");
    expect(invalid.status).toBe(400);
    const missing = await publicApp.request(api + "?opponent=" + other);
    expect(missing.status).toBe(400);
  } finally {
    store.close();
  }
});
test("duels reject events naming outsiders or missing a teammate", () => {
  expect(
    DuelEventSchema.safeParse({
      ...entry,
      match: { ...entry.match, rules: { visibility: "private" } },
    }).success,
  ).toBe(false);
  expect(
    DuelEventSchema.safeParse({
      ...entry,
      match: { ...entry.match, format: "2v2" },
    }).success,
  ).toBe(false);
  expect(
    DuelEventSchema.safeParse({
      ...entry,
      match: {
        ...entry.match,
        events: [{ ...entry.match.events[0], actor: crypto.randomUUID() }],
      },
    }).success,
  ).toBe(false);
});
