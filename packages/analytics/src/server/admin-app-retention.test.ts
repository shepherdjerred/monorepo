import { describe, expect, it } from "vitest";
import type { NormalizedEvent } from "#domain/normalize.ts";
import { createInMemoryAnalyticsRepository } from "#infrastructure/memory/in-memory-repository.ts";
import type { ConsoleTelemetryRow } from "#infrastructure/repository.ts";
import {
  MAX_RETENTION_SAMPLE_IDS,
  RetentionPruneResultSchema,
  type RetentionPruneResult,
} from "#shared/retention-contract.ts";
import { createAdminServer } from "./admin-app.ts";

const INTERNAL_TOKEN = "test-retention-token";
const AUTH_HEADERS = {
  Authorization: `Bearer ${INTERNAL_TOKEN}`,
  "Content-Type": "application/json",
};

function makeEvent(
  id: string,
  siteKey: string,
  daysAgo: number,
  now: Date,
): NormalizedEvent {
  return {
    id,
    occurredAt: new Date(now.getTime() - daysAgo * 86_400_000),
    insertId: `ins-${id}`,
    siteKey,
    stage: "prod",
    source: "web",
    event: "$pageview",
    distinctId: `user-${id}`,
    sessionId: `sess-${id}`,
    host: `${siteKey}.example.com`,
    pathname: "/",
    referrerDomain: null,
    utmSource: null,
    utmMedium: null,
    utmCampaign: null,
    utmContent: null,
    guildId: null,
    countryCode: null,
    city: null,
    browser: null,
    os: null,
    deviceType: null,
    lcpMs: null,
    inpMs: null,
    cls: null,
    fcpMs: null,
    dwellMs: null,
    maxScrollPct: null,
    properties: {},
  };
}

function makeTelemetry(
  id: string,
  consoleName: string,
  daysAgo: number,
  now: Date,
): ConsoleTelemetryRow {
  return {
    id,
    occurredAt: new Date(now.getTime() - daysAgo * 86_400_000),
    console: consoleName,
    clientId: "00000000-0000-4000-8000-000000000001",
    event: "console_route_view",
    route: "/",
    outcome: "usable",
    durationMs: 120,
    durationCapped: false,
    view: "load",
    procedure: null,
    batchSize: null,
    optional: null,
    browser: "Chrome",
    deviceType: "desktop",
  };
}

function makeUuid(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

async function postRetention(
  app: {
    request: (path: string, init: RequestInit) => Response | Promise<Response>;
  },
  body: unknown,
): Promise<RetentionPruneResult> {
  const response = await app.request("/api/v1/internal/retention", {
    method: "POST",
    headers: AUTH_HEADERS,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  expect(response.status).toBe(200);
  const json: unknown = await response.json();
  return RetentionPruneResultSchema.parse(json);
}

describe("POST /api/v1/internal/retention — auth and validation", () => {
  it("enforces bearer auth and validates payloads strictly", async () => {
    const repo = createInMemoryAnalyticsRepository();
    const unconfigured = createAdminServer({
      repo,
      consoleCaptureEnabled: () => Promise.resolve(true),
    });
    const res503 = await unconfigured.app.request(
      "/api/v1/internal/retention",
      {
        method: "POST",
        headers: AUTH_HEADERS,
        body: "{}",
      },
    );
    expect(res503.status).toBe(503);

    const server = createAdminServer({
      repo,
      internalToken: INTERNAL_TOKEN,
      consoleCaptureEnabled: () => Promise.resolve(true),
    });

    const res401 = await server.app.request("/api/v1/internal/retention", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    expect(res401.status).toBe(401);

    const badJson = await server.app.request("/api/v1/internal/retention", {
      method: "POST",
      headers: AUTH_HEADERS,
      body: "{not-json",
    });
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toEqual({ error: "invalid_json" });

    const invalidBatch = await server.app.request(
      "/api/v1/internal/retention",
      {
        method: "POST",
        headers: AUTH_HEADERS,
        body: JSON.stringify({ batchSize: 5001 }),
      },
    );
    expect(invalidBatch.status).toBe(400);

    const mismatchedScope = await server.app.request(
      "/api/v1/internal/retention",
      {
        method: "POST",
        headers: AUTH_HEADERS,
        body: JSON.stringify({
          target: "console_telemetry",
          excludedSiteKeys: ["ts-mc"],
        }),
      },
    );
    expect(mismatchedScope.status).toBe(400);

    const mismatchedConsole = await server.app.request(
      "/api/v1/internal/retention",
      {
        method: "POST",
        headers: AUTH_HEADERS,
        body: JSON.stringify({
          target: "events",
          excludedConsoles: ["hub"],
        }),
      },
    );
    expect(mismatchedConsole.status).toBe(400);
  });
});

describe("POST /api/v1/internal/retention — pruning and protection", () => {
  it("defaults to dryRun: true, caps sampleIds at 20, drains bounded batches, and protects excluded & non-event records", async () => {
    const now = new Date();
    const repo = createInMemoryAnalyticsRepository();
    await repo.seedSites([
      {
        siteKey: "scout-prod",
        hostname: "scout.example.com",
        aliases: [],
        writeToken: "tok-scout",
      },
      {
        siteKey: "ts-mc",
        hostname: "ts-mc.example.com",
        aliases: [],
        writeToken: "tok-tsmc",
      },
    ]);
    await repo.upsertPinterestSync({
      entities: [
        {
          entityType: "campaign",
          entityId: "camp-1",
          name: "Keep Me",
          status: "ACTIVE",
        },
      ],
      dailyMetrics: [],
    });
    await repo.replaceDiscordArchiveDailyStats({
      guildKey: "tsmc",
      guildId: "1043751242649829436",
      snapshotId: "00000000-0000-4000-8000-999999999999",
      rangeStartDay: "2025-01-01",
      rangeEndDay: "2025-01-01",
      guildDays: [
        {
          day: "2025-01-01",
          messages: 42,
          activeAuthors: 5,
          newAuthors: 1,
          joins: 1,
          leaves: 0,
          memberCount: 100,
          deletedMessages: 0,
        },
      ],
      channelDays: [],
      authorDays: [],
    });

    const excludedEventId = makeUuid(900);
    const expiredEvents = Array.from({ length: 25 }, (_, idx) =>
      makeEvent(makeUuid(idx + 1), "scout-prod", 400 + idx, now),
    );
    const protectedEvents = [
      makeEvent(makeUuid(801), "scout-prod", 10, now),
      makeEvent(makeUuid(802), "ts-mc", 500, now),
      makeEvent(excludedEventId, "scout-prod", 500, now),
    ];
    await repo.ingestEvents([...expiredEvents, ...protectedEvents], []);

    const server = createAdminServer({
      repo,
      internalToken: INTERNAL_TOKEN,
      consoleCaptureEnabled: () => Promise.resolve(true),
    });

    const defaultBody = await postRetention(server.app, "");
    expect(defaultBody.dryRun).toBe(true);
    expect(defaultBody.target).toBe("events");
    expect(defaultBody.retentionDays).toBe(365);
    expect(defaultBody.matchedCount).toBe(27);
    expect(defaultBody.deletedCount).toBe(0);
    expect(defaultBody.hasMore).toBe(false);
    expect(defaultBody.sampleIds).toHaveLength(MAX_RETENTION_SAMPLE_IDS);

    const drainPayload = {
      target: "events",
      retentionDays: 365,
      batchSize: 10,
      dryRun: false,
      excludedSiteKeys: ["ts-mc"],
      excludedIds: [excludedEventId],
    };

    const batch1 = await postRetention(server.app, drainPayload);
    expect(batch1.dryRun).toBe(false);
    expect(batch1.matchedCount).toBe(10);
    expect(batch1.deletedCount).toBe(10);
    expect(batch1.hasMore).toBe(true);
    expect(batch1.sampleIds).toHaveLength(10);

    const batch2 = await postRetention(server.app, drainPayload);
    expect(batch2.deletedCount).toBe(10);
    expect(batch2.hasMore).toBe(true);

    const batch3 = await postRetention(server.app, drainPayload);
    expect(batch3.deletedCount).toBe(5);
    expect(batch3.hasMore).toBe(false);

    const remaining = await repo.getLiveEvents({ stage: "prod", limit: 100 });
    expect(remaining.items.map((e) => e.id).toSorted()).toEqual(
      [makeUuid(801), makeUuid(802), excludedEventId].toSorted(),
    );

    expect(await repo.listSites()).toHaveLength(2);
    const discord = await repo.getDiscordArchiveStats("tsmc");
    expect(discord.latestDay).toBe("2025-01-01");
    const pinterest = await repo.getPinterestAttribution({ days: 30 }, now);
    expect(pinterest.campaigns).toHaveLength(1);
  });

  it("prunes expired console_telemetry in bounded batches while respecting excludedConsoles and excludedIds", async () => {
    const now = new Date();
    const repo = createInMemoryAnalyticsRepository();
    const excludedTelemetryId = makeUuid(700);
    await repo.recordConsoleTelemetry([
      makeTelemetry(makeUuid(1), "hub", 120, now),
      makeTelemetry(makeUuid(2), "hub", 110, now),
      makeTelemetry(makeUuid(3), "hub", 100, now),
      makeTelemetry(makeUuid(4), "delivery", 150, now),
      makeTelemetry(excludedTelemetryId, "hub", 150, now),
      makeTelemetry(makeUuid(5), "hub", 10, now),
    ]);

    const server = createAdminServer({
      repo,
      internalToken: INTERNAL_TOKEN,
      consoleCaptureEnabled: () => Promise.resolve(true),
    });

    const dry = await postRetention(server.app, {
      target: "console_telemetry",
      batchSize: 2,
      excludedConsoles: ["delivery"],
      excludedIds: [excludedTelemetryId],
    });
    expect(dry.dryRun).toBe(true);
    expect(dry.retentionDays).toBe(90);
    expect(dry.matchedCount).toBe(2);
    expect(dry.deletedCount).toBe(0);
    expect(dry.hasMore).toBe(true);

    const live1 = await postRetention(server.app, {
      target: "console_telemetry",
      batchSize: 2,
      dryRun: false,
      excludedConsoles: ["delivery"],
      excludedIds: [excludedTelemetryId],
    });
    expect(live1.deletedCount).toBe(2);
    expect(live1.hasMore).toBe(true);

    const live2 = await postRetention(server.app, {
      target: "console_telemetry",
      batchSize: 2,
      dryRun: false,
      excludedConsoles: ["delivery"],
      excludedIds: [excludedTelemetryId],
    });
    expect(live2.deletedCount).toBe(1);
    expect(live2.hasMore).toBe(false);

    const latency = await repo.getConsoleLatency(365, now);
    expect(latency.routes.totalEvents).toBe(3);
  });
});
