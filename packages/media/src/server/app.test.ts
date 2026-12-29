import { actor, fixture, headers } from "./http.test-support.ts";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { createMediaApp } from "./app.ts";
import type { RequestInterestApplication } from "./household/interests.ts";
import { TmdbCatalogApplication } from "#infrastructure/catalog.ts";
import type { PrismaLibraryApplication } from "#infrastructure/library/views/library.ts";
import { createDatabase } from "#infrastructure/database.ts";
import { TmdbClient } from "#integrations/tmdb.ts";

import { verifyPlexEventHttp } from "./plex-events/http.test-support.ts";

test("public Media keeps canonical Origin and CSRF authority while the old owner HTML bookmark redirects", async () => {
  const f = fixture();
  const app = createMediaApp({
    ...f.dependencies,
    publicOrigin: "https://seerr.sjer.red",
  });
  const alias = await app.request(
    "https://media.tailnet-1a49.ts.net/requests?view=mine",
    { headers: { Accept: "text/html" } },
  );
  expect(alias.status).toBe(308);
  expect(alias.headers.get("Location")).toBe(
    "https://seerr.sjer.red/requests?view=mine",
  );
  expect(alias.headers.get("Content-Security-Policy")).toContain(
    "default-src 'none'",
  );
  for (const origin of [
    "https://media.tailnet-1a49.ts.net",
    "https://evil.example",
  ]) {
    const denied = await app.request("https://seerr.sjer.red/api/v1/requests", {
      method: "POST",
      headers: { ...headers, Origin: origin },
      body: JSON.stringify({ mediaId: "media" }),
    });
    expect(denied.status).toBe(403);
  }
  const noCsrf = await app.request("https://seerr.sjer.red/api/v1/requests", {
    method: "POST",
    headers: {
      ...headers,
      Origin: "https://seerr.sjer.red",
      "X-CSRF-Token": "wrong",
    },
    body: JSON.stringify({ mediaId: "media" }),
  });
  expect(noCsrf.status).toBe(403);
  expect(f.createRequest).not.toHaveBeenCalled();
  const allowed = await app.request("https://seerr.sjer.red/api/v1/requests", {
    method: "POST",
    headers: { ...headers, Origin: "https://seerr.sjer.red" },
    body: JSON.stringify({ mediaId: "media" }),
  });
  expect(allowed.status).toBe(202);
  expect(f.createRequest).toHaveBeenCalledOnce();
});

test("capacity route is registered behind normal session authentication", async () => {
  const { dependencies } = fixture();
  const app = createMediaApp(dependencies);
  const denied = await app.request("/api/v1/admin/capacity");
  expect(denied.status).toBe(401);
  const response = await app.request("/api/v1/admin/capacity", { headers });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    schemaVersion: 1,
    samplingEnabled: false,
  });
});

test("imported activity uses the authenticated operations endpoint", async () => {
  const { dependencies } = fixture();
  const memberApp = createMediaApp(dependencies);
  const operations = "/api/v1/operations?source=sonarr";
  const signedOut = await memberApp.request(operations);
  expect(signedOut.status).toBe(401);
  const memberDenied = await memberApp.request(operations, { headers });
  expect(memberDenied.status).toBe(403);
  const ordinary = await memberApp.request("/api/v1/operations", { headers });
  expect(await ordinary.json()).toEqual([]);
  // Renamed away from `/api/v1/activity` (blocked by EasyPrivacy); no alias remains.
  const legacyPath = await memberApp.request("/api/v1/activity", { headers });
  expect(legacyPath.status).toBe(404);

  const { dependencies: ownerDependencies } = fixture();
  const session = ownerDependencies.auth.authenticate;
  ownerDependencies.auth.authenticate = async (token) => {
    const current = await session(token);
    return { ...current, actor: { ...current.actor, role: "owner" } };
  };
  const ownerApp = createMediaApp(ownerDependencies);
  const filtered = await ownerApp.request(operations, { headers });
  expect(filtered.status).toBe(200);
  expect(await filtered.json()).toEqual({ items: [], nextCursor: null });
  const invalid = await ownerApp.request("/api/v1/operations?source=unknown", {
    headers,
  });
  expect(invalid.status).toBe(400);
});

function unusedInterestRead() {
  return Promise.reject(new Error("Unused interest fixture"));
}

test("request interests add artwork only on an explicit include and refuse an unknown one", async () => {
  const { dependencies } = fixture();
  const list = vi.fn<RequestInterestApplication["list"]>(() =>
    Promise.resolve({ items: [], nextCursor: null }),
  );
  dependencies.requestInterests = {
    list,
    progress: unusedInterestRead,
    execute: unusedInterestRead,
    libraryPolicy: unusedInterestRead,
  };
  const app = createMediaApp(dependencies);
  const url = "/api/v1/request-interests";
  // An earlier client never sends the parameter and must keep its strict rows.
  const plain = await app.request(url, { headers });
  expect(plain.status).toBe(200);
  expect(list).toHaveBeenLastCalledWith(actor, null, { artwork: false });
  const requested = await app.request(`${url}?include=artwork`, { headers });
  expect(requested.status).toBe(200);
  expect(list).toHaveBeenLastCalledWith(actor, null, { artwork: true });
  const unknown = await app.request(`${url}?include=progress`, { headers });
  expect(unknown.status).toBe(400);
  expect(list).toHaveBeenCalledTimes(2);
});

test("library passes its sort and filters through and answers 400 for an unknown value or another sort's cursor", async () => {
  const { dependencies } = fixture();
  const list = vi.fn<PrismaLibraryApplication["list"]>(() =>
    Promise.resolve({ items: [], nextCursor: null }),
  );
  dependencies.library = { list };
  const app = createMediaApp(dependencies);
  const read = (query: string) =>
    app.request(`/api/v1/library${query}`, { headers });
  const status = async (query: string) => {
    const response = await read(query);
    return response.status;
  };
  const everything = {
    query: "",
    kind: "all",
    sort: "title",
    policy: "all",
    mine: "all",
    leaving: "all",
    availability: "all",
    cursor: null,
    limit: 25,
  };
  // An earlier client sends only `query`, `kind` and its title cursor.
  expect(await status("?query=&kind=all")).toBe(200);
  expect(list).toHaveBeenLastCalledWith(actor, everything);
  const titleCursor = JSON.stringify({ title: "Dune", id: "media-1" });
  const addedCursor = JSON.stringify({
    addedAt: "2026-11-01T12:00:00.000Z",
    id: "media-1",
  });
  const filtered = `?sort=added&policy=temporary&mine=following&leaving=soon&availability=available&cursor=${encodeURIComponent(addedCursor)}`;
  expect(await status(filtered)).toBe(200);
  expect(list).toHaveBeenLastCalledWith(actor, {
    ...everything,
    sort: "added",
    policy: "temporary",
    mine: "following",
    leaving: "soon",
    availability: "available",
    cursor: addedCursor,
  });
  for (const query of [
    "?sort=newest",
    "?policy=kept",
    "?mine=me",
    "?leaving=later",
    "?availability=maybe",
    `?sort=added&cursor=${encodeURIComponent(titleCursor)}`,
    `?sort=title&cursor=${encodeURIComponent(addedCursor)}`,
    `?cursor=${encodeURIComponent(addedCursor)}`,
    "?sort=added&cursor=not-json",
  ]) {
    const refused = await read(query);
    expect(refused.status, query).toBe(400);
    expect(await refused.json(), query).toMatchObject({
      error: { code: "invalid_input" },
    });
  }
  expect(list).toHaveBeenCalledTimes(2);
});

test("catalog search and discover pass the session actor and refuse an unknown feed or a page outside 1 to 5", async () => {
  const { dependencies } = fixture();
  const search = vi.fn(dependencies.catalog.search);
  const discover = vi.fn(dependencies.catalog.discover);
  dependencies.catalog = { ...dependencies.catalog, search, discover };
  const app = createMediaApp(dependencies);
  const signedIn = { headers };
  const status = async (path: string, init: RequestInit = signedIn) => {
    const response = await app.request(`/api/v1/catalog/${path}`, init);
    return response.status;
  };
  expect(await status("search?q=dune")).toBe(200);
  expect(search).toHaveBeenLastCalledWith(actor, "dune", 1);
  expect(await status("search?q=dune&page=5")).toBe(200);
  expect(search).toHaveBeenLastCalledWith(actor, "dune", 5);
  for (const page of ["0", "6", "1.5", "two", ""])
    expect(await status(`search?q=dune&page=${page}`), page).toBe(400);
  expect(search).toHaveBeenCalledTimes(2);
  expect(await status("discover?feed=trending")).toBe(200);
  expect(discover).toHaveBeenLastCalledWith(actor, "trending", 1);
  expect(await status("discover?feed=on_the_air&page=5")).toBe(200);
  expect(discover).toHaveBeenLastCalledWith(actor, "on_the_air", 5);
  for (const query of [
    "",
    "feed=popular",
    "feed=trending&page=0",
    "feed=trending&page=6",
  ])
    expect(await status(`discover?${query}`), query).toBe(400);
  expect(discover).toHaveBeenCalledTimes(2);
  expect(await status("discover?feed=trending", {})).toBe(401);
});

test("a catalog that does not answer is a typed 502, not an internal error", async () => {
  const { dependencies } = fixture();
  dependencies.catalog = new TmdbCatalogApplication(
    createDatabase("postgres://unused@127.0.0.1:1/unused"),
    new TmdbClient({ kind: "bearer", token: "fixture-token" }, () =>
      Promise.resolve(new Response("provider body", { status: 503 })),
    ),
  );
  const app = createMediaApp(dependencies);
  for (const path of ["search?q=dune", "discover?feed=trending", "movie/11"]) {
    const response = await app.request(`/api/v1/catalog/${path}`, { headers });
    expect(response.status, path).toBe(502);
    expect(await response.json()).toEqual({
      error: {
        code: "catalog_unavailable",
        message:
          "The catalog is not answering right now. Try again in a moment.",
      },
    });
  }
  expect(dependencies.onError).not.toHaveBeenCalled();
});

test("Plex hints authenticate before body reads and sanitize all event errors", async () => {
  await verifyPlexEventHttp(fixture().dependencies);
});

describe("media HTTP security and errors", () => {
  test("only manual subtitle upload accepts a body larger than the normal API limit", async () => {
    const { dependencies } = fixture();
    const app = createMediaApp(dependencies);
    const contentBase64 = Buffer.from(
      "subtitle fixture\n".repeat(5000),
    ).toString("base64");
    const upload = await app.request("/api/v1/admin/subtitles", {
      method: "POST",
      headers,
      body: JSON.stringify({
        assetId: "00000000-0000-4000-8000-000000000001",
        expectedAssetVersion: 0,
        expectedChecksum: "a".repeat(64),
        language: "en",
        filename: "fixture.srt",
        description: "Human translation",
        contentBase64,
        confirmedMatchingVideo: true,
      }),
    });
    expect(upload.status).toBe(202);
    const ordinary = await app.request("/api/v1/requests", {
      method: "POST",
      headers,
      body: JSON.stringify({ mediaId: contentBase64 }),
    });
    expect(ordinary.status).toBe(413);
  });
  test("anonymous access is denied and health remains public", async () => {
    const { dependencies } = fixture();
    const app = createMediaApp(dependencies);
    const health = await app.request("/health");
    const denied = await app.request("/api/v1/requests");
    expect(health.status).toBe(200);
    expect(denied.status).toBe(401);
  });

  test("cross-origin requests and missing CSRF never reach commands", async () => {
    const { dependencies, createRequest } = fixture();
    const app = createMediaApp(dependencies);
    const foreign = await app.request("/api/v1/requests", {
      method: "POST",
      headers: { ...headers, Origin: "https://attacker.example" },
      body: JSON.stringify({ mediaId: "media" }),
    });
    const missingCsrf = await app.request("/api/v1/requests", {
      method: "POST",
      headers: { ...headers, "X-CSRF-Token": "wrong" },
      body: JSON.stringify({ mediaId: "media" }),
    });
    expect(foreign.status).toBe(403);
    expect(missingCsrf.status).toBe(403);
    expect(createRequest).not.toHaveBeenCalled();
  });

  test("request identity comes from the session and body cannot impersonate another user", async () => {
    const { dependencies, createRequest } = fixture();
    const app = createMediaApp(dependencies);
    const rejected = await app.request("/api/v1/requests", {
      method: "POST",
      headers,
      body: JSON.stringify({ mediaId: "media", userId: "owner" }),
    });
    expect(rejected.status).toBe(400);
    const accepted = await app.request("/api/v1/requests", {
      method: "POST",
      headers,
      body: JSON.stringify({ mediaId: "media" }),
    });
    expect(accepted.status).toBe(202);
    expect(createRequest.mock.calls[0]?.[0]).toEqual(actor);
  });

  test.each([true, false])(
    "a signed-in reader is told whether downloads are on (%s)",
    async (enabled) => {
      const { dependencies } = fixture();
      dependencies.downloadsEnabled = async () => enabled;
      const app = createMediaApp(dependencies);
      const response = await app.request("/api/v1/downloads/status", {
        headers,
      });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ enabled });
    },
  );

  test("Keep remains available while new requests are gated off", async () => {
    const { dependencies, act } = fixture();
    dependencies.requestsEnabled = async () => false;
    const app = createMediaApp(dependencies);
    const request = await app.request("/api/v1/requests", {
      method: "POST",
      headers,
      body: JSON.stringify({ mediaId: "media" }),
    });
    const keep = await app.request("/api/v1/media/media/actions", {
      method: "POST",
      headers,
      body: JSON.stringify({ action: "keep", expectedVersion: 0 }),
    });
    expect(request.status).toBe(503);
    expect(keep.status).toBe(202);
    expect(act).toHaveBeenCalledOnce();
  });

  test("invalid inbound JSON returns400, corrupt internal data returns500", async () => {
    const { dependencies } = fixture();
    dependencies.media.profiles = async () => {
      z.string().parse(123);
      return [];
    };
    const app = createMediaApp(dependencies);
    const invalid = await app.request("/api/v1/requests", {
      method: "POST",
      headers,
      body: "{",
    });
    expect(invalid.status).toBe(400);
    const response = await app.request("/api/v1/profiles", { headers });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("123");
    expect(dependencies.onError).toHaveBeenCalledOnce();
  });
});

describe("HTTP conditional caching and logout cache clearing", () => {
  test("heavy read-only JSON routes emit private no-cache, Vary Cookie, and weak ETag 304", async () => {
    const { dependencies } = fixture();
    const session = dependencies.auth.authenticate;
    dependencies.auth.authenticate = async (token) => {
      const current = await session(token);
      return { ...current, actor: { ...current.actor, role: "owner" } };
    };
    dependencies.catalog = {
      ...dependencies.catalog,
      details: () =>
        Promise.resolve({
          externalId: 11,
          kind: "movie" as const,
          title: "Star Wars",
          overview: "",
          date: "1977-05-25",
          posterPath: null,
          backdropPath: null,
          originalLanguage: "en",
          library: null,
          libraryAccess: "current" as const,
          runtimeMinutes: 121,
          seasons: [],
        }),
    };
    dependencies.playback = {
      people: () => Promise.resolve([]),
      history: () => Promise.resolve({ items: [], nextCursor: null }),
      timeline: () => Promise.resolve({ items: [], nextCursor: null }),
      nowPlaying: () =>
        Promise.resolve({ observedAt: null, stale: false, items: [] }),
      statistics: () =>
        Promise.resolve({
          plays: 0,
          watchedMs: 0,
          completedPlays: 0,
          minimumPlayMs: 120_000,
          completionPercent: 85,
          topTitles: [],
          topUsers: [],
          topPlatforms: [],
          decisions: [],
        }),
      importHistory: () =>
        Promise.reject(new Error("Unused importHistory fixture")),
      sealHandoff: () =>
        Promise.reject(new Error("Unused sealHandoff fixture")),
      handoffStatus: () =>
        Promise.reject(new Error("Unused handoffStatus fixture")),
    };
    dependencies.qualityGuide = {
      status: () => Promise.resolve([]),
      preview: () => Promise.reject(new Error("Unused preview fixture")),
      apply: () => Promise.reject(new Error("Unused apply fixture")),
    };
    const app = createMediaApp(dependencies);
    const routes = [
      "/api/v1/catalog/discover?feed=trending",
      "/api/v1/catalog/movie/11",
      "/api/v1/playback/statistics",
      "/api/v1/admin/quality-guide/formats",
    ];
    for (const route of routes) {
      const first = await app.request(route, { headers });
      expect(first.status, route).toBe(200);
      expect(first.headers.get("Cache-Control"), route).toBe(
        "private, no-cache",
      );
      expect(first.headers.get("Cache-Control"), route).not.toContain(
        "max-age",
      );
      expect(first.headers.get("Vary"), route).toBe("Cookie");
      const tag = first.headers.get("ETag");
      expect(tag, route).toMatch(/^W\/"[\da-f]+"$/u);
      if (tag === null) throw new Error(`Missing ETag on ${route}`);

      const notModified = await app.request(route, {
        headers: { ...headers, "If-None-Match": tag },
      });
      expect(notModified.status, route).toBe(304);
      expect(notModified.headers.get("Cache-Control"), route).toBe(
        "private, no-cache",
      );
      expect(notModified.headers.get("Vary"), route).toBe("Cookie");
      expect(notModified.headers.get("ETag"), route).toBe(tag);
      expect(await notModified.text(), route).toBe("");

      const stale = await app.request(route, {
        headers: { ...headers, "If-None-Match": 'W/"different"' },
      });
      expect(stale.status, route).toBe(200);

      const unauthenticated = await app.request(route);
      expect(unauthenticated.status, route).toBe(401);
      expect(unauthenticated.headers.get("Cache-Control"), route).toBe(
        "no-store",
      );
      expect(unauthenticated.headers.get("ETag"), route).toBeNull();
    }

    // Other JSON routes keep default `no-store` with no ETag.
    for (const route of [
      "/api/v1/catalog/search?q=dune",
      "/api/v1/admin/capacity",
    ]) {
      const response = await app.request(route, { headers });
      expect(response.status, route).toBe(200);
      expect(response.headers.get("Cache-Control"), route).toBe("no-store");
      expect(response.headers.get("ETag"), route).toBeNull();
    }
  });

  test("logout emits Clear-Site-Data cache header and plex profiles forwards refresh=1", async () => {
    const { dependencies } = fixture();
    const profiles = vi.fn(dependencies.plexAdmin.profiles);
    dependencies.plexAdmin = { ...dependencies.plexAdmin, profiles };
    const app = createMediaApp(dependencies);

    const logout = await app.request("/api/v1/auth/logout", {
      method: "POST",
      headers,
    });
    expect(logout.status).toBe(204);
    expect(logout.headers.get("Clear-Site-Data")).toBe('"cache"');

    const refreshed = await app.request(
      "/api/v1/admin/plex/profiles?refresh=1",
      { headers },
    );
    expect(refreshed.status).toBe(200);
    expect(profiles).toHaveBeenCalledWith(actor, { refresh: true });
  });
});
