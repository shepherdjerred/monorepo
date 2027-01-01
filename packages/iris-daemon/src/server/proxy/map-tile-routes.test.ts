import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, test } from "vitest";
import {
  buildUpstreamTileUrls,
  registerMapTileRoutes,
  validateMapProxyPath,
  validateMapTileParams,
} from "#src/server/proxy/map-tile-routes.ts";

let tempDir: string | null = null;

afterEach(async () => {
  if (tempDir !== null) {
    await rm(tempDir, { recursive: true, force: true });
    tempDir = null;
  }
});

describe("validateMapTileParams", () => {
  test("accepts valid light/dark coordinates and strips optional .png suffix", () => {
    expect(validateMapTileParams("light", "12", "656", "1433.png")).toEqual({
      theme: "light",
      z: 12,
      x: 656,
      y: 1433,
    });
    expect(validateMapTileParams("dark", "0", "0", "0")).toEqual({
      theme: "dark",
      z: 0,
      x: 0,
      y: 0,
    });
  });

  test("rejects unknown themes, out-of-range zooms, negative or out-of-bounds coords, and path traversal", () => {
    expect(validateMapTileParams("satellite", "10", "1", "1")).toBeNull();
    expect(validateMapTileParams("light", "25", "1", "1")).toBeNull();
    expect(validateMapTileParams("light", "2", "4", "1")).toBeNull();
    expect(validateMapTileParams("light", "2", "-1", "1")).toBeNull();
    expect(validateMapTileParams("light", "2", "..", "1")).toBeNull();
  });

  test("builds OpenStreetMap upstream tile URLs", () => {
    const urls = buildUpstreamTileUrls({
      theme: "dark",
      z: 12,
      x: 656,
      y: 1433,
    });
    expect(urls).toEqual(["https://tile.openstreetmap.org/12/656/1433.png"]);
  });
});

describe("validateMapProxyPath", () => {
  test("allows OpenFreeMap styles, planet, vector tiles, fonts, sprites, and natural_earth", () => {
    expect(validateMapProxyPath("styles/positron")).toBe("styles/positron");
    expect(validateMapProxyPath("styles/dark")).toBe("styles/dark");
    expect(validateMapProxyPath("planet")).toBe("planet");
    expect(
      validateMapProxyPath("planet/20261227_080001_pt/12/656/1433.pbf"),
    ).toBe("planet/20261227_080001_pt/12/656/1433.pbf");
    expect(validateMapProxyPath("fonts/Noto%20Sans%20Regular/0-255.pbf")).toBe(
      "fonts/Noto Sans Regular/0-255.pbf",
    );
    expect(validateMapProxyPath("sprites/ofm_f384/ofm@2x.png")).toBe(
      "sprites/ofm_f384/ofm@2x.png",
    );
  });

  test("rejects traversal, arbitrary hosts, or unknown paths", () => {
    expect(validateMapProxyPath("../secrets/env")).toBeNull();
    expect(validateMapProxyPath("styles/evil")).toBeNull();
    expect(validateMapProxyPath("https://evil.example/a.pbf")).toBeNull();
  });
});

describe("registerMapTileRoutes", () => {
  test("proxies, caches, and serves tiles with strict headers while rejecting invalid requests", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "iris-map-tiles-"));
    const app = new Hono();
    let fetchCount = 0;
    const samplePng = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

    registerMapTileRoutes(app, tempDir, async () => {
      fetchCount += 1;
      return { bytes: samplePng, contentType: "image/png" };
    });

    const badRes = await app.request(
      "http://localhost/api/map-tiles/light/99/0/0",
    );
    expect(badRes.status).toBe(400);

    const firstRes = await app.request(
      "http://localhost/api/map-tiles/light/12/656/1433.png",
    );
    expect(firstRes.status).toBe(200);
    expect(firstRes.headers.get("content-type")).toBe("image/png");
    expect(firstRes.headers.get("content-security-policy")).toBe(
      "default-src 'none'",
    );
    expect(fetchCount).toBe(1);

    const secondRes = await app.request(
      "http://localhost/api/map-tiles/light/12/656/1433.png",
    );
    expect(secondRes.status).toBe(200);
    expect(fetchCount).toBe(1);
  });

  test("rewrites OpenFreeMap style URLs to same-origin /api/map-proxy/ and caches upstream bytes", async () => {
    tempDir = await mkdtemp(path.join(os.tmpdir(), "iris-map-proxy-"));
    const app = new Hono();
    let fetchCount = 0;
    const rawStyle = JSON.stringify({
      version: 8,
      sprite: "https://tiles.openfreemap.org/sprites/ofm_f384/ofm",
      glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
      sources: {
        openmaptiles: {
          type: "vector",
          url: "https://tiles.openfreemap.org/planet",
        },
      },
      layers: [],
    });

    registerMapTileRoutes(app, tempDir, async () => {
      fetchCount += 1;
      return {
        bytes: new TextEncoder().encode(rawStyle),
        contentType: "application/json",
      };
    });

    const bad = await app.request(
      "http://localhost/api/map-proxy/styles/unknown",
    );
    expect(bad.status).toBe(400);

    const res1 = await app.request(
      "https://jobs.tailnet-1a49.ts.net/api/map-proxy/styles/positron",
    );
    expect(res1.status).toBe(200);
    const body1 = await res1.text();
    expect(body1).toContain(
      "https://jobs.tailnet-1a49.ts.net/api/map-proxy/planet",
    );
    expect(body1).not.toContain("https://tiles.openfreemap.org/");
    expect(fetchCount).toBe(1);

    const res2 = await app.request(
      "https://jobs.tailnet-1a49.ts.net/api/map-proxy/styles/positron",
    );
    expect(res2.status).toBe(200);
    expect(fetchCount).toBe(1);
  });
});
