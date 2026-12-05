import { describe, expect, it } from "vitest";
import { createIngestRateLimiter } from "#domain/rate-limit.ts";
import { buildSitesCatalog } from "#domain/sites-config.ts";
import { createInMemoryAnalyticsRepository } from "#infrastructure/memory/in-memory-repository.ts";
import { createIngestApp } from "./ingest-app.ts";

const catalog = buildSitesCatalog({
  sites: [
    { key: "scout-prod", hostname: "scout-for-lol.com" },
    { key: "sjer-red", hostname: "sjer.red" },
  ],
});

const humanUa =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";

describe("analytics ingest app — static, CORS, and sendBeacon", () => {
  it("serves /healthz, /t.js with CORP cross-origin + ETag, and 404 JSON on unknown routes", async () => {
    const repo = createInMemoryAnalyticsRepository();
    const app = createIngestApp({ repo, catalog });

    const health = await app.request("/healthz");
    expect(health.status).toBe(200);
    expect(await health.text()).toBe("ok");

    const script = await app.request("/t.js");
    expect(script.status).toBe(200);
    expect(script.headers.get("Cross-Origin-Resource-Policy")).toBe(
      "cross-origin",
    );
    expect(script.headers.get("Cache-Control")).toContain("max-age=3600");
    const etag = script.headers.get("ETag");
    expect(etag).toMatch(/^"[0-9a-f]{16}"$/u);

    const notModified = await app.request("/t.js", {
      headers: { "If-None-Match": etag ?? "" },
    });
    expect(notModified.status).toBe(304);

    const adminBlocked = await app.request("/trpc/overview");
    expect(adminBlocked.status).toBe(404);
    expect(await adminBlocked.json()).toEqual({ error: "not_found" });
  });

  it("enforces origin-validated CORS and accepts text/plain sendBeacon on /v1/capture", async () => {
    const repo = createInMemoryAnalyticsRepository();
    const app = createIngestApp({ repo, catalog });

    const badPreflight = await app.request("/v1/capture", {
      method: "OPTIONS",
      headers: { Origin: "https://evil.example.com" },
    });
    expect(badPreflight.status).toBe(403);

    const okPreflight = await app.request("/v1/capture", {
      method: "OPTIONS",
      headers: { Origin: "https://scout-for-lol.com" },
    });
    expect(okPreflight.status).toBe(204);
    expect(okPreflight.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://scout-for-lol.com",
    );

    const beaconRes = await app.request("/v1/capture", {
      method: "POST",
      headers: {
        Origin: "https://scout-for-lol.com",
        "Content-Type": "text/plain;charset=UTF-8",
        "User-Agent": humanUa,
        "CF-IPCountry": "US",
        "CF-IPCity": "Seattle",
      },
      body: JSON.stringify({
        events: [
          {
            event: "$pageview",
            distinctId: "anon_beacon",
            sessionId: "sess_beacon",
            insertId: "ins_beacon_1",
            host: "scout-for-lol.com",
            pathname: "/pricing",
          },
        ],
      }),
    });
    expect(beaconRes.status).toBe(202);
    expect(await beaconRes.json()).toEqual({
      status: "ok",
      accepted: 1,
      duplicates: 0,
      dropped: 0,
    });

    const live = await repo.getLiveEvents({ stage: "prod", limit: 10 });
    expect(live.items).toHaveLength(1);
    expect(live.items[0]?.countryCode).toBe("US");
    expect(live.items[0]?.browser).toBe("Chrome");
  });
});

describe("analytics ingest app — filtering, PostHog /batch/, and limits", () => {
  it("drops bot user-agents and dev hosts in prod, and accepts PostHog /batch/", async () => {
    const repo = createInMemoryAnalyticsRepository();
    const app = createIngestApp({ repo, catalog });

    const botRes = await app.request("/v1/capture", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "Googlebot/2.1 (+http://www.google.com/bot.html)",
      },
      body: JSON.stringify({
        event: "$pageview",
        distinctId: "bot_1",
        host: "sjer.red",
      }),
    });
    expect(botRes.status).toBe(202);
    expect(await botRes.json()).toEqual({
      status: "ok",
      accepted: 0,
      duplicates: 0,
      dropped: 1,
    });

    const devHostRes = await app.request("/v1/capture", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": humanUa,
      },
      body: JSON.stringify({
        event: "$pageview",
        distinctId: "dev_1",
        host: "localhost:5173",
        stage: "prod",
      }),
    });
    expect(devHostRes.status).toBe(202);
    expect(await devHostRes.json()).toEqual({
      status: "ok",
      accepted: 0,
      duplicates: 0,
      dropped: 1,
    });

    const batchRes = await app.request("/batch/", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        api_key: "phc_test",
        batch: [
          {
            event: "guild_installed",
            distinct_id: "discord_10",
            properties: {
              $insert_id: "ph_ins_1",
              guild_id: "g_100",
              source: "discord",
            },
          },
          {
            event: "guild_installed",
            distinct_id: "discord_10",
            properties: {
              $insert_id: "ph_ins_1",
              guild_id: "g_100",
              source: "discord",
            },
          },
        ],
      }),
    });
    expect(batchRes.status).toBe(200);
    expect(await batchRes.json()).toEqual({
      status: 1,
      accepted: 1,
      duplicates: 1,
      dropped: 0,
    });
  });

  it("enforces 256 KiB payload limit and rate limits with 429 Retry-After", async () => {
    const repo = createInMemoryAnalyticsRepository();
    const rateLimiter = createIngestRateLimiter({
      ipCapacity: 1,
      ipRefillPerSec: 0.001,
    });
    const app = createIngestApp({ repo, catalog, rateLimiter });

    const tooBig = await app.request("/v1/capture", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "a".repeat(260 * 1024),
    });
    expect(tooBig.status).toBe(413);

    const first = await app.request("/v1/capture", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": humanUa,
        "CF-Connecting-IP": "198.51.100.77",
      },
      body: JSON.stringify({
        event: "$pageview",
        distinctId: "u1",
        host: "sjer.red",
      }),
    });
    expect(first.status).toBe(202);

    const limited = await app.request("/v1/capture", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": humanUa,
        "CF-Connecting-IP": "198.51.100.77",
      },
      body: JSON.stringify({
        event: "$pageview",
        distinctId: "u1",
        host: "sjer.red",
      }),
    });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("Retry-After"))).toBeGreaterThanOrEqual(
      1,
    );
  });
});
