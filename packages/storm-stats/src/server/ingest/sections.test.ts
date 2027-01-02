import { expect, test, vi } from "vitest";
import samples from "#contracts/ingest-samples.json" with { type: "json" };
import {
  IngestBatchAckSchema,
  type IngestBatchAck,
} from "@shepherdjerred/storm-stats/server/ingest/ack.ts";
import { INGEST_CONTRACT } from "@shepherdjerred/storm-stats/shared/contract.ts";
import { IngestBatchSchema } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { createIngestApp } from "@shepherdjerred/storm-stats/server/app.ts";
import { createStormStatsMetrics } from "@shepherdjerred/storm-stats/server/metrics.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { basePlayerSnapshot } from "@shepherdjerred/storm-stats/server/test-harness.ts";

const TOKEN = "synthetic-ingest-token-for-tests";
const POPULATED = IngestBatchSchema.parse(samples.populated);
const SERVER = POPULATED.serverSnapshot;
const DOMAINS = POPULATED.domainSnapshots;
if (SERVER === null || DOMAINS === null || SERVER.economy === null) {
  throw new Error("The populated sample must have both snapshots");
}
const ECONOMY = SERVER.economy;
const AT = new Date("2026-12-09T12:01:00Z");

const TOO_MANY_FLOWS = Array.from(
  { length: INGEST_CONTRACT.maxEconomyFlows + 1 },
  (_, index) => ({
    day: "2026-12-09",
    reason: `lock:${String(index)}`,
    inflows: 1,
    outflows: 0,
    net: 1,
  }),
);

/** Sends one batch to a new storm-stats and hands over everything it did. */
async function send(
  batch: unknown,
  check: (result: {
    status: number;
    body: unknown;
    store: StormStatsStore;
    metrics: string;
    logged: string[];
  }) => void,
): Promise<void> {
  const store = StormStatsStore.open(":memory:");
  const metrics = createStormStatsMetrics();
  const logged: string[] = [];
  const warn = vi.spyOn(console, "warn").mockImplementation((line) => {
    logged.push(String(line));
  });
  try {
    const app = createIngestApp({
      store,
      metrics,
      ingestToken: TOKEN,
      ingestEnabled: () => Promise.resolve(true),
      staffRetentionMode: async () => "report",
      now: () => AT,
    });
    const response = await app.request("/api/v1/ingest", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${TOKEN}`,
      },
      body: JSON.stringify(batch),
    });
    check({
      status: response.status,
      body: await response.json(),
      store,
      metrics: await metrics.register.metrics(),
      logged,
    });
  } finally {
    warn.mockRestore();
    store.close();
  }
}

function refusedSections(body: unknown): string[] {
  const ack: IngestBatchAck = IngestBatchAckSchema.parse(body);
  return ack.refusedSections.map(({ section }) => section);
}

test("an oversized economy section doesn't hold back queued events or other sections", async () => {
  const batch = {
    ...POPULATED,
    serverSnapshot: {
      ...SERVER,
      economy: { ...ECONOMY, dailyFlows: TOO_MANY_FLOWS },
    },
  };
  // Before sections were checked on their own, this refused the whole batch.
  expect(IngestBatchSchema.safeParse(batch).success).toBe(false);
  await send(batch, ({ status, body, store, metrics, logged }) => {
    expect(status).toBe(200);
    const ack = IngestBatchAckSchema.parse(body);
    expect(ack.acceptedEvents).toBe(POPULATED.events.length);
    expect(refusedSections(body)).toEqual(["economy"]);

    const economy = store.getEconomyOverview(AT);
    expect(economy.dailyFlows).toEqual([]);
    expect(economy.towns).toHaveLength(SERVER.towns?.length ?? 0);
    expect(economy.shopMarket).not.toBeNull();
    expect(
      store.getServerHealthSample(SERVER.capturedAt)?.sample,
    ).not.toBeNull();

    expect(metrics).toContain(
      'storm_stats_ingest_refused_sections_total{section="economy",service="storm-stats"} 1',
    );
    expect(metrics).toContain(
      'storm_stats_ingest_refused_sections_total{section="rwfMaps",service="storm-stats"} 0',
    );
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("serverSnapshot.economy.dailyFlows");
  });
});

test("the same batch without the oversized list stores the economy too", async () => {
  await send(POPULATED, ({ status, body, store }) => {
    expect(status).toBe(200);
    expect(refusedSections(body)).toEqual([]);
    expect(store.getEconomyOverview(AT).dailyFlows).toHaveLength(
      ECONOMY.dailyFlows.length,
    );
  });
});

test.each([
  ["onlinePlayers", { serverSnapshot: { ...SERVER, onlinePlayers: 1 } }],
  ["towns", { serverSnapshot: { ...SERVER, towns: [{}] } }],
  ["health", { serverSnapshot: { ...SERVER, health: {} } }],
  ["serverSnapshot", { serverSnapshot: { ...SERVER, maxPlayers: -1 } }],
  ["shopMarket", { domainSnapshots: { ...DOMAINS, shopMarket: {} } }],
  ["creativePlots", { domainSnapshots: { ...DOMAINS, creativePlots: [{}] } }],
  [
    "stargateNetworks",
    { domainSnapshots: { ...DOMAINS, stargateNetworks: 1 } },
  ],
  ["rwfBots", { domainSnapshots: { ...DOMAINS, rwfBots: [{}] } }],
  ["rwfMaps", { domainSnapshots: { ...DOMAINS, rwfMaps: [{}] } }],
  ["seasonal", { domainSnapshots: { ...DOMAINS, seasonal: {} } }],
  ["domainSnapshots", { domainSnapshots: { ...DOMAINS, surprise: 1 } }],
  ["playerSnapshots", { playerSnapshots: "none" }],
])(
  "an invalid %s section is the only part refused",
  async (section, change) => {
    await send({ ...POPULATED, ...change }, ({ status, body }) => {
      expect(status).toBe(200);
      expect(refusedSections(body)).toEqual([section]);
      expect(IngestBatchAckSchema.parse(body).acceptedEvents).toBe(
        POPULATED.events.length,
      );
    });
  },
);

test("a refused player list keeps the towns and records no player count", async () => {
  const batch = {
    ...POPULATED,
    serverSnapshot: { ...SERVER, onlinePlayers: [{}] },
  };
  await send(batch, ({ store }) => {
    expect(store.getEconomyOverview(AT).towns).toHaveLength(
      SERVER.towns?.length ?? 0,
    );
    expect(store.getOverview(AT).kpis.peakOnlineAt).toBeNull();
    expect(store.getServerHealthSample(SERVER.capturedAt)).toBeNull();
  });
});

test("one invalid player snapshot doesn't hold back the others", async () => {
  const first = basePlayerSnapshot(
    "aaaaaaaa-0000-4000-8000-000000000001",
    "2026-12-09T12:00:00Z",
  );
  const second = basePlayerSnapshot(
    "aaaaaaaa-0000-4000-8000-000000000002",
    "2026-12-09T12:00:00Z",
  );
  const batch = {
    ...POPULATED,
    events: [],
    playerSnapshots: [{ ...first, crystals: -1, powerLevel: -1 }, second],
  };
  await send(batch, ({ status, body }) => {
    expect(status).toBe(200);
    expect(refusedSections(body)).toEqual(["playerSnapshots"]);
    expect(IngestBatchAckSchema.parse(body).updatedPlayers).toBe(1);
  });
});

test("an invalid event still refuses the batch and is named, beside a refused section", async () => {
  const eventId = "11111111-1111-4111-8111-111111111111";
  const batch = {
    ...POPULATED,
    events: [{ eventId, type: "no_such_event" }],
    serverSnapshot: { ...SERVER, towns: [{}] },
  };
  await send(batch, ({ status, body }) => {
    expect(status).toBe(400);
    expect(body).toMatchObject({ invalidEvents: [{ eventId }] });
  });
});
