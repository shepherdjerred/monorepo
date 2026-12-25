import { describe, expect, it } from "vitest";
import type { ConsoleTelemetryRow } from "#infrastructure/repository.ts";
import { createInMemoryAnalyticsRepository } from "#infrastructure/memory/in-memory-repository.ts";
import { sharedTestRepository } from "./postgres-test-database.ts";

const NOW = new Date("2026-12-24T12:00:00.000Z");

const requireRepo = sharedTestRepository();

function row(
  overrides: Partial<ConsoleTelemetryRow> = {},
): ConsoleTelemetryRow {
  return {
    id: crypto.randomUUID(),
    occurredAt: new Date(NOW.getTime() - 60_000),
    console: "test-engine",
    clientId: "6f1b2f0e-54a5-4a0e-9d0b-0d9a3c1f7e21",
    event: "console_route_view",
    route: "/",
    outcome: "usable",
    durationMs: 1000,
    durationCapped: false,
    view: "load",
    procedure: null,
    batchSize: null,
    optional: null,
    browser: "Chrome",
    deviceType: "desktop",
    ...overrides,
  };
}

const slowCall = {
  event: "console_api_slow",
  outcome: "ok",
  view: null,
  procedure: "overview.workspaces",
  batchSize: 2,
  optional: false,
} as const;

describe("console telemetry in PostgreSQL", () => {
  it("dedupes, aggregates as the in-memory store does, and expires", async () => {
    const postgres = requireRepo();
    const memory = createInMemoryAnalyticsRepository();
    const rows = [
      row(),
      row({ durationMs: 2000 }),
      row({ durationMs: 4000 }),
      row({ outcome: "abandoned", durationMs: 90_000 }),
      row({ outcome: "error", durationMs: 700 }),
      row({ view: "navigate", durationMs: 300 }),
      row({
        route: "/runs/$runId",
        deviceType: null,
        outcome: "abandoned",
        durationMs: 3_600_000,
        durationCapped: true,
      }),
      row({ ...slowCall, durationMs: 47_000 }),
      row({ ...slowCall, durationMs: 90_000, outcome: "aborted" }),
      row({ ...slowCall, durationMs: 600, optional: true }),
      row({ occurredAt: new Date(NOW.getTime() - 91 * 86_400_000) }),
    ];
    for (const store of [postgres, memory]) {
      expect(await store.recordConsoleTelemetry(rows)).toBe(rows.length);
      expect(await store.recordConsoleTelemetry(rows)).toBe(0);
    }

    const latency = await postgres.getConsoleLatency(7, NOW);
    expect(latency).toEqual(await memory.getConsoleLatency(7, NOW));
    expect(latency.routes.rows).toEqual([
      expect.objectContaining({
        route: "/runs/$runId",
        device: "unknown",
        usable: 0,
        p50Ms: null,
        abandoned: 1,
        capped: 1,
      }),
      {
        console: "test-engine",
        route: "/",
        view: "load",
        device: "desktop",
        usable: 3,
        p50Ms: 2000,
        p95Ms: 3800,
        failed: 1,
        abandoned: 1,
        abandonedP50Ms: 90_000,
        slowestMs: 90_000,
        capped: 0,
      },
      expect.objectContaining({ route: "/", view: "navigate", usable: 1 }),
    ]);
    expect(latency.routes.totalEvents).toBe(7);
    expect(latency.slowCalls.rows).toHaveLength(2);

    for (const store of [postgres, memory]) {
      expect(await store.deleteExpiredConsoleTelemetry(NOW)).toBe(1);
      expect(await store.deleteExpiredConsoleTelemetry(NOW)).toBe(0);
    }
  });

  it("is readable from the SQL explorer and invisible to web analytics", async () => {
    const postgres = requireRepo();
    const result = await postgres.executeReadOnlySql({
      query:
        "SELECT event, COUNT(*)::int AS n FROM console_telemetry GROUP BY event ORDER BY event",
      limit: 10,
    });
    expect(result.rows).toEqual([
      { event: "console_api_slow", n: 3 },
      { event: "console_route_view", n: 7 },
    ]);
    const live = await postgres.getLiveEvents({ stage: "all", limit: 50 });
    expect(live.items).toEqual([]);
    const persons = await postgres.executeReadOnlySql({
      query: "SELECT COUNT(*)::int AS n FROM persons",
      limit: 1,
    });
    expect(persons.rows).toEqual([{ n: 0 }]);
  });

  it("keeps a single very slow call when more than 100 groups exist", async () => {
    const at = new Date("2026-10-01T00:00:00.000Z");
    const calls = Array.from({ length: 150 }, (_, i) =>
      row({
        ...slowCall,
        occurredAt: at,
        procedure: `fake.${String(i)}`,
        durationMs: i === 149 ? 940_000 : 500 + i,
      }),
    );
    for (const store of [requireRepo(), createInMemoryAnalyticsRepository()]) {
      await store.recordConsoleTelemetry(calls);
      const { slowCalls } = await store.getConsoleLatency(1, at);
      expect(slowCalls.totalGroups).toBe(150);
      expect(slowCalls.rows).toHaveLength(100);
      expect(slowCalls.rows[0]).toMatchObject({
        procedure: "fake.149",
        slowestMs: 940_000,
      });
      const { tiles } = await store.getDashboard(
        { id: "console-latency", days: 1, stage: "prod" },
        at,
      );
      expect(tiles[1]?.description).toContain("slowest 100 of 150");
      expect(
        await store.deleteExpiredConsoleTelemetry(
          new Date(at.getTime() + 91 * 86_400_000),
        ),
      ).toBeGreaterThanOrEqual(150);
    }
  });
});
