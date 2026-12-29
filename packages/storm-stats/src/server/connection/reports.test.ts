import { Database } from "bun:sqlite";
import { expect, test } from "vitest";
import type { IngestBatch } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import {
  ConnectionDiagnosticEventSchema,
  ConnectionReportSchema,
  connectionReportCode,
} from "@shepherdjerred/storm-stats/shared/connection-diagnostics.ts";
import {
  createIngestApp,
  createPublicApp,
  createStaffApp,
} from "@shepherdjerred/storm-stats/server/app.ts";
import {
  loadOwnerReportCode,
  pruneConnectionDiagnostics,
  storeConnectionDiagnostic,
} from "./reports.ts";
import { initializeSchema } from "@shepherdjerred/storm-stats/server/schema.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";
import { createTestSkinTextures } from "@shepherdjerred/storm-stats/server/test-harness.ts";

function reportFixture() {
  return {
    type: "connection_diagnostic" as const,
    eventId: crypto.randomUUID(),
    occurredAt: new Date().toISOString(),
    sessionId: crypto.randomUUID(),
    playerUuid: crypto.randomUUID(),
    playerName: "TestPilot",
    reason: "timeout" as const,
    samples: [
      {
        ageSeconds: 0,
        keepalivesSent: 0,
        replies: 0,
        lastRttMs: 94,
        oldestPendingMs: 30_000,
        chunksSent: 0,
        outboundBytes: 12,
        inboundBytes: 0,
      },
    ],
  };
}

test("the report shape accepts ordered samples and rejects duplicates or private fields", () => {
  const event = reportFixture();
  const previous = { ...event.samples[0], ageSeconds: 1 };
  const final = event.samples[0];
  expect(
    ConnectionDiagnosticEventSchema.safeParse({
      ...event,
      samples: [previous, final],
    }).success,
  ).toBe(true);
  expect(
    ConnectionDiagnosticEventSchema.safeParse({
      ...event,
      samples: [final, final],
    }).success,
  ).toBe(false);
  expect(
    ConnectionDiagnosticEventSchema.safeParse({
      ...event,
      samples: [{ ...final, address: "hidden" }],
    }).success,
  ).toBe(false);
});

test("report lookup requires staff access and reads are uncached and bounded by expiry", async () => {
  const store = StormStatsStore.open();
  const event = reportFixture();
  let now = new Date(event.occurredAt);
  const code = connectionReportCode(event.eventId);
  const deps = {
    store,
    publicEnabled: async () => true,
    skinTextures: createTestSkinTextures(store),
    now: () => now,
  };
  const ingestToken = "storm-stats-test-ingest-capability";
  try {
    const ingest = createIngestApp({
      store,
      ingestToken,
      ingestEnabled: async () => true,
      staffRetentionMode: async () => "report",
    });
    const ingestHeaders = {
      authorization: `Bearer ${ingestToken}`,
      "Content-Type": "application/json",
    };
    const capability = await ingest.request("/api/v1/ingest/capabilities", {
      headers: ingestHeaders,
    });
    expect(await capability.json()).toMatchObject({
      connectionDiagnostics: true,
    });
    const batch: IngestBatch = {
      schemaVersion: 3,
      batchId: crypto.randomUUID(),
      serverName: "Test Server",
      sentAt: event.occurredAt,
      events: [event, event],
      playerSnapshots: [],
      serverSnapshot: null,
      domainSnapshots: null,
    };
    const ingested = await ingest.request("/api/v1/ingest", {
      method: "POST",
      headers: ingestHeaders,
      body: JSON.stringify(batch),
    });
    expect(ingested.status).toBe(200);
    expect(await ingested.json()).toMatchObject({
      acceptedEvents: 1,
      duplicateEvents: 1,
    });

    const staff = createStaffApp(deps);
    const publicApp = createPublicApp(deps);
    const prefix = "/api/staff/connection-reports";
    const lookup = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code }),
    };
    const publicRecent = await publicApp.request(`${prefix}/recent`);
    const publicLookup = await publicApp.request(`${prefix}/lookup`, lookup);
    expect(publicRecent.status).toBe(404);
    expect(publicLookup.status).toBe(404);
    const result = await staff.request(`${prefix}/lookup`, lookup);
    expect(result.headers.get("Cache-Control")).toBe("private, no-store");
    expect(ConnectionReportSchema.parse(await result.json())).toEqual({
      code,
      occurredAt: event.occurredAt,
      playerName: event.playerName,
      samples: event.samples,
    });
    now = new Date(now.getTime() + 8 * 24 * 60 * 60 * 1000);
    const expired = await staff.request(`${prefix}/lookup`, lookup);
    expect(expired.status).toBe(404);
    expect(expired.headers.get("Cache-Control")).toBe("private, no-store");
  } finally {
    store.close();
  }
});

test("shared schema upgrades an existing database and preserves stored reports when reopened", () => {
  const db = new Database(":memory:");
  try {
    initializeSchema(db);
    db.run("UPDATE server_state SET server_name = 'Older world' WHERE id = 1");
    // Simulate a database created before diagnostics were introduced.
    db.run("DROP TABLE connection_diagnostics");
    initializeSchema(db);
    const report = reportFixture();
    const now = new Date(report.occurredAt);
    storeConnectionDiagnostic(db, report);
    initializeSchema(db);
    expect(
      db.query("SELECT server_name FROM server_state WHERE id = 1").get(),
    ).toEqual({
      server_name: "Older world",
    });
    expect(
      loadOwnerReportCode(db, report.playerUuid, report.sessionId, now),
    ).toBe(connectionReportCode(report.eventId));
  } finally {
    db.close();
  }
});

test("owner codes bind to the report's player and session and expired rows are pruned", () => {
  const db = new Database(":memory:");
  try {
    initializeSchema(db);
    const report = reportFixture();
    const now = new Date(report.occurredAt);
    storeConnectionDiagnostic(db, report);
    expect(
      loadOwnerReportCode(db, report.playerUuid, report.sessionId, now),
    ).toBe(connectionReportCode(report.eventId));
    expect(
      loadOwnerReportCode(db, crypto.randomUUID(), report.sessionId, now),
    ).toBeNull();
    expect(
      loadOwnerReportCode(db, report.playerUuid, crypto.randomUUID(), now),
    ).toBeNull();
    pruneConnectionDiagnostics(
      db,
      new Date(now.getTime() + 8 * 24 * 60 * 60 * 1000),
    );
    expect(
      loadOwnerReportCode(db, report.playerUuid, report.sessionId, now),
    ).toBeNull();
  } finally {
    db.close();
  }
});
