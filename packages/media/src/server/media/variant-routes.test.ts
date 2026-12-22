import { describe, expect, test, vi } from "vitest";
import { createMediaApp } from "#server/app.ts";
import { actor, fixture, headers } from "#server/http.test-support.ts";
import type { MediaActor } from "#application/auth.ts";

const ownerActor: MediaActor = {
  ...actor,
  id: "owner",
  plexAccountId: "plex-owner",
  displayName: "Owner",
  role: "owner",
};

describe("variant & upgrade-lock HTTP routes", () => {
  test("GET /api/v1/catalog/:kind/:tmdbId/variants returns cached suggestions for authenticated users", async () => {
    const f = fixture();
    const suggest = vi.fn(() =>
      Promise.resolve({
        kind: "movie" as const,
        tmdbId: 78,
        cached: true,
        scannedAt: "2026-12-21T00:00:00.000Z",
        suggestions: [
          {
            label: "Final Cut",
            sampleTitle: "Blade.Runner.1982.Final.Cut.2160p",
            releaseCount: 3,
            trackers: ["privatehd"],
            plexEditionLabel: "Final Cut",
          },
        ],
      }),
    );
    f.dependencies.variantSuggestions = { suggest };
    const app = createMediaApp(f.dependencies);

    const response = await app.request(
      "/api/v1/catalog/movie/78/variants?title=Blade%20Runner&year=1982",
      { headers: { Cookie: headers.Cookie } },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      kind: "movie",
      tmdbId: 78,
      cached: true,
      suggestions: [{ label: "Final Cut", plexEditionLabel: "Final Cut" }],
    });
    expect(suggest).toHaveBeenCalledWith({
      actor,
      kind: "movie",
      tmdbId: 78,
      title: "Blade Runner",
      year: 1982,
      forceRefresh: false,
    });
  });

  test("GET /api/v1/catalog/:kind/:tmdbId/variants?refresh=true requires owner role", async () => {
    const f = fixture();
    const suggest = vi.fn(() =>
      Promise.resolve({
        kind: "movie" as const,
        tmdbId: 78,
        cached: false,
        scannedAt: "2026-12-22T00:00:00.000Z",
        suggestions: [],
      }),
    );
    f.dependencies.variantSuggestions = { suggest };

    const memberApp = createMediaApp(f.dependencies);
    const forbidden = await memberApp.request(
      "/api/v1/catalog/movie/78/variants?refresh=true",
      { headers: { Cookie: headers.Cookie } },
    );
    expect(forbidden.status).toBe(403);
    expect(suggest).not.toHaveBeenCalled();

    f.dependencies.auth.authenticate = () =>
      Promise.resolve({ actor: ownerActor, csrfHash: "csrf-hash" });
    const ownerApp = createMediaApp(f.dependencies);
    const ok = await ownerApp.request(
      "/api/v1/catalog/movie/78/variants?refresh=true",
      { headers: { Cookie: headers.Cookie } },
    );
    expect(ok.status).toBe(200);
    expect(suggest).toHaveBeenCalledWith({
      actor: ownerActor,
      kind: "movie",
      tmdbId: 78,
      title: undefined,
      year: undefined,
      forceRefresh: true,
    });
  });

  test("POST /api/v1/requests accepts variant and plexEditionLabel for movies and TV", async () => {
    const f = fixture();
    const app = createMediaApp(f.dependencies);

    const response = await app.request("/api/v1/requests", {
      method: "POST",
      headers,
      body: JSON.stringify({
        mediaId: "media-tv-1",
        variant: "Peacock Superfan episodes",
        plexEditionLabel: null,
        subtitleLanguages: ["en"],
      }),
    });
    expect(response.status).toBe(202);
    expect(f.createRequest).toHaveBeenCalledWith(
      actor,
      "request-key",
      expect.objectContaining({
        mediaId: "media-tv-1",
        variant: "Peacock Superfan episodes",
        plexEditionLabel: null,
      }),
    );
  });

  test("PATCH /api/v1/media/:id/upgrade-lock requires owner role", async () => {
    const f = fixture();
    const memberApp = createMediaApp(f.dependencies);
    const forbidden = await memberApp.request(
      "/api/v1/media/media-1/upgrade-lock",
      {
        method: "PATCH",
        headers,
        body: JSON.stringify({ upgradeLocked: true }),
      },
    );
    expect(forbidden.status).toBe(403);

    f.dependencies.auth.authenticate = () =>
      Promise.resolve({ actor: ownerActor, csrfHash: "csrf-hash" });
    const ownerApp = createMediaApp(f.dependencies);
    const ok = await ownerApp.request("/api/v1/media/media-1/upgrade-lock", {
      method: "PATCH",
      headers,
      body: JSON.stringify({ upgradeLocked: true }),
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({
      mediaId: "media-1",
      upgradeLocked: true,
      version: 1,
    });
  });
});
