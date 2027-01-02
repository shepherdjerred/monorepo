import { Hono } from "hono";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { IngestBatch } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import {
  EventResponseSchema,
  EventsResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/events.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { eventsReads } from "./events.ts";
import { registerNextReads } from "./reads.ts";

const SENT_AT = "2026-12-30T20:00:00.000Z";
const PLAYED = "aaaaaaaa-0000-4000-8000-000000000001";
const GONE = "aaaaaaaa-0000-4000-8000-000000000002";
const UNNAMED = "aaaaaaaa-0000-4000-8000-000000000003";

let store = StormStatsStore.open(":memory:");
let sequence = 0;
beforeEach(() => {
  store = StormStatsStore.open(":memory:");
});
afterEach(() => {
  store.close();
});

function send(batch: Partial<IngestBatch>): void {
  sequence += 1;
  store.ingestBatch({
    schemaVersion: 3,
    batchId: `ba7cba7c-0000-4000-8000-${String(sequence).padStart(12, "0")}`,
    serverName: "The Storm",
    sentAt: SENT_AT,
    events: [],
    playerSnapshots: [],
    serverSnapshot: null,
    domainSnapshots: null,
    ...batch,
  });
}

function played(uuid: string, name: string): void {
  send({
    events: [
      {
        type: "session_ended",
        eventId: uuid.replace("aaaaaaaa", "e0e0e0e0"),
        occurredAt: SENT_AT,
        sessionId: uuid.replace("aaaaaaaa", "5e5e5e5e"),
        playerUuid: uuid,
        playerName: name,
        startedAt: SENT_AT,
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

/** The snapshot the game server sends while the 2026 Winter Vigil runs. */
function sendVigil(): void {
  played(PLAYED, "SampleOne");
  played(UNNAMED, UNNAMED);
  send({
    domainSnapshots: {
      capturedAt: SENT_AT,
      shopMarket: null,
      creativePlots: null,
      stargateNetworks: null,
      rwfBots: null,
      rwfMaps: null,
      seasonal: {
        timeZone: "America/Los_Angeles",
        upcomingEvents: [],
        activeEvents: [
          {
            id: "winter_vigil",
            title: "Winter Vigil",
            theme: "winter",
            currency: "vigil_embers",
            firstDay: "2026-12-24",
            lastDay: "2027-01-01",
            inGracePeriod: false,
            activities: [
              {
                id: "presents",
                name: "Lost Presents",
                kind: "hunt",
                total: 40,
                target: 15,
                participants: 3,
                leaders: [
                  { uuid: GONE, name: "LongGone", value: 15 },
                  { uuid: UNNAMED, name: UNNAMED, value: 14 },
                  { uuid: PLAYED, name: "SampleOne", value: 11 },
                ],
              },
            ],
          },
        ],
      },
    },
  });
}

async function get(address: string, now: string) {
  const app = new Hono();
  registerNextReads(
    app,
    {
      store,
      now: () => new Date(now),
      viewer: "public",
      enabled: () => Promise.resolve(true),
    },
    eventsReads,
  );
  const response = await app.request(address);
  return { status: response.status, body: await response.json() };
}

async function events(now: string) {
  const { body } = await get("/api/v1/events", now);
  return EventsResponseSchema.parse(body);
}

async function status(address: string, now: string) {
  const answer = await get(address, now);
  return answer.status;
}

test("lists all twelve events, the running one first", async () => {
  const { today, events: listed, live } = await events("2026-12-31T20:00:00Z");
  expect(today).toBe("2026-12-31");
  expect(listed).toHaveLength(12);
  expect(listed.slice(0, 2).map(({ slug }) => slug)).toEqual([
    "winter-vigil",
    "deep-freeze",
  ]);
  expect(live).toEqual([]);
});

test.each([
  // Midnight Pacific is 08:00 UTC.
  ["2026-12-24T07:59:00Z", "2026-12-23", false, false],
  ["2026-12-24T08:00:00Z", "2026-12-24", true, true],
  ["2027-01-02T07:59:00Z", "2027-01-01", true, true],
  // Its shop stays open two days after the event.
  ["2027-01-02T08:00:00Z", "2027-01-02", false, true],
  ["2027-01-04T07:59:00Z", "2027-01-03", false, true],
  ["2027-01-04T08:00:00Z", "2027-01-04", false, false],
])("at %s (%s)", async (now, today, running, reported) => {
  sendVigil();
  const answer = await events(now);
  expect(answer.today).toBe(today);
  const vigil = answer.events.find(({ slug }) => slug === "winter-vigil");
  expect(
    vigil !== undefined &&
      vigil.occurrence.firstDate <= today &&
      vigil.occurrence.lastDate >= today,
  ).toBe(running);
  expect(answer.live.map(({ slug }) => slug)).toEqual(
    reported ? ["winter-vigil"] : [],
  );
});

test("standings list only named people who have played since records began", async () => {
  sendVigil();
  const answer = await events("2026-12-31T20:00:00Z");
  const [live] = answer.live;
  expect(live?.activities[0]?.leaders).toMatchObject([
    { name: "SampleOne", value: 11 },
  ]);
  // The server-wide figures still count everyone.
  expect(live?.activities[0]).toMatchObject({ total: 40, participants: 3 });
});

test("an event answers for its next run, and keeps no past results", async () => {
  const now = "2026-12-31T20:00:00Z";
  const { body } = await get("/api/v1/events/deep-freeze", now);
  const next = EventResponseSchema.parse(body);
  expect(next.event.occurrence).toEqual({
    year: 2027,
    firstDate: "2027-01-15",
    lastDate: "2027-01-21",
    shopUntil: "2027-01-21",
  });
  expect(await status("/api/v1/events/deep-freeze/2027", now)).toBe(200);
  expect(await status("/api/v1/events/deep-freeze/2026", now)).toBe(404);
  expect(await status("/api/v1/events/deep_freeze", now)).toBe(404);
  expect(await status("/api/v1/events/nothing/2027", now)).toBe(404);
});

test("an ended run stays while its shop is open and still reported", async () => {
  sendVigil();
  const now = "2027-01-03T20:00:00Z";
  const { body } = await get("/api/v1/events/winter-vigil/2026", now);
  const ended = EventResponseSchema.parse(body);
  expect(ended.live?.shopUntil).toBe("2027-01-03");
  expect(
    await status("/api/v1/events/winter-vigil/2026", "2027-01-05T20:00:00Z"),
  ).toBe(404);
});
