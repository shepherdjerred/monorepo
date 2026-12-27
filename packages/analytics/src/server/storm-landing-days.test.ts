import { describe, expect, it, vi } from "vitest";
import { buildSitesCatalog } from "#domain/sites-config.ts";
import { makeFixtureEvent } from "#infrastructure/memory/fixture-web-events.ts";
import { createInMemoryAnalyticsRepository } from "#infrastructure/memory/in-memory-repository.ts";
import { createIngestApp } from "./ingest-app.ts";

const catalog = buildSitesCatalog({
  sites: [
    { key: "ts-mc", hostname: "ts-mc.net" },
    {
      key: "landing-pages",
      hostname: "public.ts-mc.net",
      aliases: ["join.ts-mc.net"],
    },
  ],
});
const now = new Date("2026-11-01T17:00:00Z");
const path = "/storm/landing-days";

describe("public Storm landing totals", () => {
  it("counts only production web views and successful address copies by Pacific day", async () => {
    const repo = createInMemoryAnalyticsRepository();
    const base = makeFixtureEvent({
      occurredAt: now,
      event: "$pageview",
      distinctId: "private-id",
      siteKey: "landing-pages",
      host: "join.ts-mc.net",
      pathname: "/",
    });
    const portal = { siteKey: "ts-mc", host: "ts-mc.net", pathname: "/" };
    const campaign = { host: "public.ts-mc.net", pathname: "/the-storm/" };
    const copy = {
      event: "storm_server_address_copied",
      host: null,
      pathname: null,
      properties: { field: "address", page_key: "the-storm" },
    };
    const cases = [
      {},
      portal,
      campaign,
      { ...campaign, pathname: "/the-storm/about/" },
      { occurredAt: new Date("2026-08-04T07:00:00Z") },
      { occurredAt: new Date("2026-08-04T06:59:59Z") },
      { occurredAt: new Date("2026-11-01T06:59:59Z") },
      { occurredAt: new Date("2026-11-01T17:00:01Z") },
      { host: "public.ts-mc.net" },
      { ...portal, pathname: "/threads/" },
      { stage: "dev" },
      { source: "import" },
      { host: null, pathname: null },
      copy,
      { ...copy, siteKey: "ts-mc", properties: { field: "address" } },
      { ...copy, ...portal },
      { ...copy, siteKey: "ts-mc", properties: { field: "port" } },
      { ...copy, properties: { field: "address", page_key: "other" } },
      { ...copy, siteKey: "other" },
      { ...copy, ...campaign, pathname: "/private/" },
      { ...copy, source: "minecraft" },
      { ...copy, stage: "test" },
    ];
    await repo.ingestEvents(
      cases.map((item) => ({ ...base, ...item, id: crypto.randomUUID() })),
      [],
    );
    const app = createIngestApp({ repo, catalog, now: () => now });
    const response = await app.request(
      path + "?siteKey=other&stage=dev&days=365",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=60");
    expect(await response.json()).toEqual({
      days: [
        { day: "2026-08-04", visits: 1, copies: 0 },
        { day: "2026-10-31", visits: 1, copies: 0 },
        { day: "2026-11-01", visits: 4, copies: 3 },
      ],
    });
  });

  it("shares concurrent requests, expires after five minutes, and retries failed reads", async () => {
    const repo = createInMemoryAnalyticsRepository();
    const read = vi
      .fn(repo.getStormLandingDays)
      .mockRejectedValueOnce(new Error("unavailable"));
    let clock = now;
    const app = createIngestApp({
      repo: { ...repo, getStormLandingDays: read },
      catalog,
      now: () => clock,
    });
    const failed = await app.request(path);
    expect(failed.status).toBe(500);
    const [a, b] = await Promise.all([
      app.request(path),
      app.request(path + "?x=1"),
    ]);
    expect(await a.json()).toEqual({ days: [] });
    expect(await b.json()).toEqual({ days: [] });
    expect(read).toHaveBeenCalledTimes(2);
    clock = new Date(now.getTime() + 300_000);
    const refreshed = await app.request(path);
    expect(refreshed.status).toBe(200);
    expect(read).toHaveBeenCalledTimes(3);
  });
});
