import { describe, expect, test, vi } from "vitest";
import type { MediaActor } from "#application/auth.ts";
import { CredentialCipher } from "#application/security.ts";
import {
  ProviderIdSchema,
  type ProviderRegistry,
} from "#automation/providers.ts";
import {
  readActiveDownloads,
  type ActiveDownloadsDb,
} from "#infrastructure/interactive-search/downloads.ts";
import { runInteractiveReleaseGrab } from "#infrastructure/interactive-search/grab.ts";
import type {
  InteractiveGrabDb,
  InteractiveGrabTx,
} from "#infrastructure/interactive-search/grab-target.ts";
import {
  testMediaProvider,
  type ProviderTestDb,
} from "#infrastructure/interactive-search/provider-test.ts";
import { runInteractiveReleaseSearch } from "#infrastructure/interactive-search/search.ts";
import type { InteractiveTargetReader } from "#infrastructure/interactive-search/target-types.ts";
import { IntegrationError } from "#integrations/http.ts";
import type { ProviderCandidate } from "#integrations/providers.ts";
import { createMediaApp } from "#server/app.ts";
import { fixture, headers } from "#server/http.test-support.ts";
import type { InteractiveSearchPort } from "#server/media/interactive-search-routes.ts";
import {
  InteractiveGrabResponseSchema,
  InteractiveSearchResponseSchema,
  ProviderTestResponseSchema,
} from "#shared/interactive-search/contract.ts";

const ownerActor: MediaActor = {
  id: "owner-1",
  plexAccountId: "plex-owner",
  displayName: "Owner",
  role: "owner",
  restricted: false,
  version: 1,
};

function ownerAppFixture() {
  const created = fixture();
  created.dependencies.auth = {
    ...created.dependencies.auth,
    authenticate: () =>
      Promise.resolve({ actor: ownerActor, csrfHash: "csrf-hash" }),
  };
  return created;
}

describe("interactive search, grab, downloads, and provider test HTTP routes", () => {
  test("enforces owner-only access on all four endpoints", async () => {
    const { dependencies } = fixture();
    const app = createMediaApp(dependencies);

    const search = await app.request("/api/v1/media/m-1/releases/search", {
      method: "POST",
      headers,
      body: JSON.stringify({}),
    });
    expect(search.status).toBe(403);

    const grab = await app.request("/api/v1/media/m-1/releases/grab", {
      method: "POST",
      headers,
      body: JSON.stringify({
        providerId: "privatehd",
        title: "Dune.2021.2160p",
        downloadUrl: "https://privatehd.to/dl/1",
      }),
    });
    expect(grab.status).toBe(403);

    const downloads = await app.request("/api/v1/manage/downloads", {
      method: "GET",
      headers,
    });
    expect(downloads.status).toBe(403);

    const testProvider = await app.request(
      "/api/v1/manage/providers/privatehd/test",
      { method: "POST", headers, body: JSON.stringify({}) },
    );
    expect(testProvider.status).toBe(403);
  });

  test("routes search, grab (force + lockUpgrade), downloads, and provider test for owner", async () => {
    const { dependencies } = ownerAppFixture();
    const grabSpy = vi.fn(() =>
      Promise.resolve({
        ok: true as const,
        operationId: "op-grab-1",
        upgradeLocked: true,
      }),
    );
    dependencies.interactiveSearch = {
      searchReleases: vi.fn<InteractiveSearchPort["searchReleases"]>(
        (_actor, mediaId, input) =>
          Promise.resolve({
            mediaId,
            searchedAt: "2026-12-22T00:00:00.000Z",
            providersQueried: ["privatehd", "knaben"],
            providerErrors: [
              { providerName: "AvistaZ", message: "rate-limited (HTTP 429)" },
            ],
            results: [
              {
                candidateId: "cand-1",
                title: `${input.query ?? "Dune"}.2021.2160p.Remux`,
                tracker: "PrivateHD",
                providerId: "privatehd",
                providerName: "PrivateHD",
                providerTier: "preferred" as const,
                quality: "Remux-2160p",
                qualityRank: 4,
                sizeBytes: 50_000_000_000,
                seeders: 42,
                leechers: 3,
                publishDate: null,
                infoHash: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                downloadUrl: "https://privatehd.to/dl/1",
                trashScore: 2500,
                matchedFormats: [{ name: "TrueHD ATMOS", score: 1500 }],
                rejected: false,
                rejectionReasons: [],
                variantMatch: {
                  matched: true,
                  confidence: 0.92,
                  cached: false,
                },
              },
            ],
          }),
      ),
      grabRelease: grabSpy,
      activeDownloads: vi.fn(() =>
        Promise.resolve({
          asOf: "2026-12-22T00:00:00.000Z",
          items: [],
        }),
      ),
      testProvider: vi.fn((_actor, providerId) =>
        Promise.resolve({
          ok: true,
          latencyMs: 95,
          message: `Connected to ${String(providerId)}`,
          sampleCount: 12,
        }),
      ),
    };
    const app = createMediaApp(dependencies);

    const searchRes = await app.request("/api/v1/media/m-1/releases/search", {
      method: "POST",
      headers,
      body: JSON.stringify({ query: "Dune Part Two", includeRejected: true }),
    });
    expect(searchRes.status).toBe(200);
    const searchJson = InteractiveSearchResponseSchema.parse(
      await searchRes.json(),
    );
    expect(searchJson.providersQueried).toEqual(["privatehd", "knaben"]);
    expect(searchJson.providerErrors).toHaveLength(1);
    expect(searchJson.results[0]?.providerTier).toBe("preferred");

    const grabRes = await app.request("/api/v1/media/m-1/releases/grab", {
      method: "POST",
      headers,
      body: JSON.stringify({
        candidateId: "cand-1",
        providerId: "privatehd",
        title: "Dune.2021.2160p.Remux",
        downloadUrl: "https://privatehd.to/dl/1",
        force: true,
        lockUpgrade: true,
      }),
    });
    expect(grabRes.status).toBe(202);
    expect(InteractiveGrabResponseSchema.parse(await grabRes.json())).toEqual({
      ok: true,
      operationId: "op-grab-1",
      upgradeLocked: true,
    });
    expect(grabSpy).toHaveBeenCalledWith(
      ownerActor,
      "m-1",
      expect.objectContaining({ force: true, lockUpgrade: true }),
    );

    const downloadsRes = await app.request("/api/v1/manage/downloads", {
      method: "GET",
      headers,
    });
    expect(downloadsRes.status).toBe(200);

    const testRes = await app.request(
      "/api/v1/manage/providers/privatehd/test",
      { method: "POST", headers, body: JSON.stringify({}) },
    );
    expect(testRes.status).toBe(200);
    expect(
      ProviderTestResponseSchema.parse(await testRes.json()),
    ).toMatchObject({
      ok: true,
      latencyMs: 95,
      sampleCount: 12,
    });

    const invalidTest = await app.request(
      "/api/v1/manage/providers/not-a-provider/test",
      { method: "POST", headers, body: JSON.stringify({}) },
    );
    expect(invalidTest.status).toBe(400);
  });
});

describe("interactive search and grab services", () => {
  test("queries AvistaZ providers first, isolates per-provider failures, and ranks preferred tier above fallback", async () => {
    const queryOrder: string[] = [];
    const providers: ProviderRegistry = {
      async withProvider(providerId, work) {
        queryOrder.push(providerId);
        if (providerId === "avistaz") {
          throw new IntegrationError("avistaz", "rate-limited", 429);
        }
        const parsedId = ProviderIdSchema.parse(providerId);
        const candidate: ProviderCandidate = {
          providerId: parsedId,
          providerReleaseId: `rel-${parsedId}`,
          title: "Dune.2021.1080p.WEB-DL.DDP5.1.H264-GROUP",
          sizeBytes: 6_000_000_000,
          seeders: parsedId === "privatehd" ? 15 : 90,
          leechers: 2,
          infoHash:
            parsedId === "privatehd"
              ? "1111111111111111111111111111111111111111"
              : "2222222222222222222222222222222222222222",
          detailsUrl: `https://${parsedId}.example/rel`,
          download: {
            kind: parsedId === "privatehd" ? "torrent" : "magnet",
            value:
              parsedId === "privatehd"
                ? "https://privatehd.to/dl/1"
                : "magnet:?xt=urn:btih:2222222222222222222222222222222222222222",
          },
        };
        return work({
          search: () => Promise.resolve([candidate]),
        });
      },
    };
    const db: InteractiveTargetReader = {
      mediaItem: {
        findUnique: vi.fn(() =>
          Promise.resolve({
            id: "movie-1",
            kind: "movie",
            title: "Dune",
            year: 2021,
            titleDistinct: null,
            tmdbId: 438_631,
            externalIds: {},
            runtimeMinutes: 155,
            originalLanguage: "en",
            seasonNumber: null,
            episodeNumber: null,
            parent: null,
          }),
        ),
        findFirst: vi.fn(() => Promise.resolve(null)),
        findMany: vi.fn(() => Promise.resolve([])),
      },
      mediaIntent: { findUnique: vi.fn(() => Promise.resolve(null)) },
      qualityProfileDefault: { findUnique: vi.fn(() => Promise.resolve(null)) },
      qualityProfileVersion: { findUnique: vi.fn(() => Promise.resolve(null)) },
      mediaProvider: {
        findMany: vi.fn(() =>
          Promise.resolve([
            { id: "knaben", enabled: true, configuration: {} },
            { id: "privatehd", enabled: true, configuration: {} },
            { id: "avistaz", enabled: true, configuration: {} },
          ]),
        ),
      },
      releaseCandidate: {
        upsert: vi.fn(() => Promise.resolve({ id: "persisted-1" })),
      },
      variantDecisionCache: {
        findMany: vi.fn(() => Promise.resolve([])),
        upsert: vi.fn(() => Promise.resolve({})),
      },
    };

    const response = await runInteractiveReleaseSearch(
      { db, providers, now: () => new Date("2026-12-22T01:00:00.000Z") },
      ownerActor,
      "movie-1",
      { includeRejected: true },
    );

    expect(queryOrder).toEqual(["avistaz", "privatehd", "knaben"]);
    expect(response.providersQueried).toEqual([
      "avistaz",
      "privatehd",
      "knaben",
    ]);
    expect(response.providerErrors).toEqual([
      { providerName: "AvistaZ", message: "rate-limited (HTTP 429)" },
    ]);
    expect(response.results.map((r) => r.providerId)).toEqual([
      "privatehd",
      "knaben",
    ]);
    expect(response.results[0]?.providerTier).toBe("preferred");
    expect(response.results[1]?.providerTier).toBe("fallback");
  });
});

describe("interactive grab services", () => {
  test("grab omits downloadUrl from queued payload, enforces force on rejected releases, and initializes epoch + profile", async () => {
    const upsertIntent = vi.fn(() =>
      Promise.resolve({ generation: 2, upgradeLocked: true }),
    );
    const updateAssets = vi.fn(() => Promise.resolve({ count: 1 }));
    const tx: InteractiveGrabTx = {
      mediaRuntimeState: {
        findUniqueOrThrow: vi.fn(() => Promise.resolve({ recoveryEpoch: 7 })),
      },
      qualityProfileDefault: {
        findUnique: vi.fn(() => Promise.resolve({ profileId: "prof-movie-1" })),
      },
      releaseCandidate: {
        upsert: vi.fn(() => Promise.resolve({ id: "cand-1" })),
      },
      mediaIntent: {
        findUnique: vi.fn(() =>
          Promise.resolve({ upgradeLocked: false, profileId: null }),
        ),
        upsert: upsertIntent,
      },
      assetCoverage: {
        findMany: vi.fn(() => Promise.resolve([{ assetId: "asset-1" }])),
      },
      libraryAsset: { updateMany: updateAssets },
      mediaItem: { update: vi.fn(() => Promise.resolve({})) },
      applicationEvent: { create: vi.fn(() => Promise.resolve({})) },
    };
    const db: InteractiveGrabDb<InteractiveGrabTx> = {
      mediaItem: {
        findUnique: vi.fn(() =>
          Promise.resolve({
            id: "movie-1",
            kind: "movie",
            title: "Dune",
            year: 2021,
            seasonNumber: null,
            episodeNumber: null,
            parent: null,
          }),
        ),
        findFirst: vi.fn(() => Promise.resolve(null)),
      },
      releaseCandidate: {
        findUnique: vi.fn(() =>
          Promise.resolve({
            id: "cand-rejected",
            evaluation: {
              accepted: false,
              qualityRank: 0,
              score: -1000,
              reasons: ["score_below_minimum"],
            },
          }),
        ),
      },
      $transaction: (fn) => fn(tx),
    };
    const enqueue = vi.fn(() => Promise.resolve("op-manual-1"));
    const privateUrl =
      "https://privatehd.to/torrent/download/secret-passkey-99999";

    await expect(
      runInteractiveReleaseGrab({ db, enqueue }, ownerActor, "movie-1", {
        candidateId: "cand-rejected",
        providerId: "knaben",
        title: "Dune.2021.CAM",
        downloadUrl: privateUrl,
        force: false,
        lockUpgrade: false,
      }),
    ).rejects.toThrow("rejected by quality rules");

    const forced = await runInteractiveReleaseGrab(
      { db, enqueue },
      ownerActor,
      "movie-1",
      {
        candidateId: "cand-rejected",
        providerId: "knaben",
        title: "Dune.2021.CAM",
        downloadUrl: privateUrl,
        force: true,
        lockUpgrade: true,
      },
    );
    expect(forced).toEqual({
      ok: true,
      operationId: "op-manual-1",
      upgradeLocked: true,
    });
    expect(upsertIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          automationEpoch: 7,
          profileId: "prof-movie-1",
          upgradeLocked: true,
        }),
        update: expect.objectContaining({
          automationEpoch: 7,
          profileId: "prof-movie-1",
          upgradeLocked: true,
        }),
      }),
    );
    expect(updateAssets).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        kind: "reconcile_media",
        payload: {
          mediaId: "movie-1",
          generation: 2,
          releaseId: "cand-rejected",
          manualGrab: true,
          force: true,
          lockUpgrade: true,
        },
      }),
    );
    expect(JSON.stringify(enqueue.mock.calls)).not.toContain("downloadUrl");
    expect(JSON.stringify(enqueue.mock.calls)).not.toContain(
      "secret-passkey-99999",
    );
  });
});

describe("interactive season/series grab targeting", () => {
  test("season/series grab targets first concrete episode and errors cleanly without default quality profile", async () => {
    const upsertIntent = vi.fn(() =>
      Promise.resolve({ generation: 1, upgradeLocked: false }),
    );
    let defaultProfile: { profileId: string } | null = {
      profileId: "prof-series-1",
    };
    const tx: InteractiveGrabTx = {
      mediaRuntimeState: {
        findUniqueOrThrow: vi.fn(() => Promise.resolve({ recoveryEpoch: 3 })),
      },
      qualityProfileDefault: {
        findUnique: vi.fn(() => Promise.resolve(defaultProfile)),
      },
      releaseCandidate: {
        upsert: vi.fn(() => Promise.resolve({ id: "cand-pack-1" })),
      },
      mediaIntent: {
        findUnique: vi.fn(() => Promise.resolve(null)),
        upsert: upsertIntent,
      },
      assetCoverage: { findMany: vi.fn(() => Promise.resolve([])) },
      libraryAsset: { updateMany: vi.fn(() => Promise.resolve({ count: 0 })) },
      mediaItem: { update: vi.fn(() => Promise.resolve({})) },
      applicationEvent: { create: vi.fn(() => Promise.resolve({})) },
    };
    const seasonRow = {
      id: "season-1",
      kind: "season",
      title: "Severance: Season 1",
      year: 2022,
      seasonNumber: 1,
      episodeNumber: null,
      parent: { id: "series-1", kind: "series", parent: null },
    };
    const episodeRow = {
      id: "episode-1",
      kind: "episode",
      title: "Good News About Hell",
      year: 2022,
      seasonNumber: 1,
      episodeNumber: 1,
      parent: {
        id: "season-1",
        kind: "season",
        parent: { id: "series-1", kind: "series" },
      },
    };
    const db: InteractiveGrabDb<InteractiveGrabTx> = {
      mediaItem: {
        findUnique: vi.fn(() => Promise.resolve(seasonRow)),
        findFirst: vi.fn(() => Promise.resolve(episodeRow)),
      },
      releaseCandidate: { findUnique: vi.fn(() => Promise.resolve(null)) },
      $transaction: (fn) => fn(tx),
    };
    const enqueue = vi.fn(() => Promise.resolve("op-ep-1"));

    const result = await runInteractiveReleaseGrab(
      { db, enqueue },
      ownerActor,
      "season-1",
      {
        providerId: "knaben",
        title: "Severance.S01.1080p.WEB-DL",
        downloadUrl: "https://tracker.invalid/dl?passkey=abc123",
        force: false,
        lockUpgrade: false,
      },
    );
    expect(result).toEqual({
      ok: true,
      operationId: "op-ep-1",
      upgradeLocked: false,
    });
    expect(upsertIntent).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          mediaId: "episode-1",
          editionRootId: "series-1",
          profileId: "prof-series-1",
          automationEpoch: 3,
        }),
      }),
    );
    expect(enqueue).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        targetId: "episode-1",
        payload: expect.objectContaining({ mediaId: "episode-1" }),
      }),
    );
    expect(JSON.stringify(enqueue.mock.calls)).not.toContain("passkey=abc123");

    defaultProfile = null;
    await expect(
      runInteractiveReleaseGrab({ db, enqueue }, ownerActor, "season-1", {
        providerId: "knaben",
        title: "Severance.S01.1080p.WEB-DL",
        downloadUrl: "https://tracker.invalid/dl?passkey=abc123",
        force: false,
        lockUpgrade: false,
      }),
    ).rejects.toMatchObject({ code: "quality_profile_required", status: 409 });
  });
});

describe("active downloads and provider connection test services", () => {
  test("readActiveDownloads surfaces torrent progress, speed, ETA, and errors", async () => {
    const db: ActiveDownloadsDb = {
      acquisitionAttempt: {
        findMany: vi.fn(() =>
          Promise.resolve([
            {
              id: "attempt-1",
              mediaIds: ["movie-1"],
              state: "downloading",
              torrentId: "torrent-1",
              failure: null,
              updatedAt: new Date("2026-12-22T01:00:00.000Z"),
              release: {
                id: "rel-1",
                providerId: "privatehd",
                title: "Dune.2021.2160p.Remux",
                attributes: { sizeBytes: 60_000_000_000 },
              },
              torrent: {
                id: "torrent-1",
                providerId: "privatehd",
                state: "downloading",
                observation: {
                  torrent: {
                    state: "downloading",
                    progress: 0.45,
                    dlspeed: 25_000_000,
                    upspeed: 1_000_000,
                    eta: 420,
                    size: 60_000_000_000,
                  },
                },
              },
            },
          ]),
        ),
      },
      mediaItem: {
        findMany: vi.fn(() =>
          Promise.resolve([
            { id: "movie-1", title: "Dune", kind: "movie", parent: null },
          ]),
        ),
      },
    };

    const result = await readActiveDownloads(
      db,
      ownerActor,
      () => new Date("2026-12-22T01:01:00.000Z"),
    );
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      mediaId: "movie-1",
      title: "Dune",
      providerName: "PrivateHD",
      providerTier: "preferred",
      progress: 0.45,
      downloadSpeedBytesPerSec: 25_000_000,
      etaSeconds: 420,
    });
  });

  test("testMediaProvider reports ok/fail with latency without throwing on connectivity failure", async () => {
    const cipher = new CredentialCipher(Buffer.alloc(32, 1).toString("base64"));
    const db: ProviderTestDb = {
      mediaProvider: {
        findUnique: vi.fn(() => Promise.resolve(null)),
        updateMany: vi.fn(() => Promise.resolve({ count: 1 })),
      },
      credential: {
        findUnique: vi.fn(() => Promise.resolve(null)),
      },
    };

    const okResult = await testMediaProvider(
      {
        db,
        cipher,
        probe: () =>
          Promise.resolve({
            ok: true,
            message: "Authenticated with PrivateHD",
            sampleCount: 7,
          }),
      },
      ownerActor,
      "privatehd",
    );
    expect(okResult.ok).toBe(true);
    expect(okResult.sampleCount).toBe(7);
    expect(okResult.latencyMs).toBeGreaterThanOrEqual(0);

    const failResult = await testMediaProvider(
      {
        db,
        cipher,
        probe: () =>
          Promise.reject(new IntegrationError("avistaz", "authentication")),
      },
      ownerActor,
      "avistaz",
    );
    expect(failResult.ok).toBe(false);
    expect(failResult.message).toContain("Authentication failed");
  });
});
