import { expect, test } from "vitest";
import { randomBytes } from "node:crypto";
import { DatabaseProviderRegistry } from "#automation/providers.ts";
import { createMovieWorkflowFixture } from "#testing/movie-workflow/fixture.ts";
import { testPlexBindingExecution } from "#testing/plex-binding-execution.ts";
import { compileQualityGuide } from "#domain/quality-guide/compile.ts";
import guides from "#domain/quality-guide/guide-fixture.json";
import { nextProviderAvailability } from "#domain/provider-availability.ts";
import { createMovieNetworkFacetV4 } from "./activities.ts";

test("later pages compete with all first pages before one durable reservation", async () => {
  const f = await createMovieWorkflowFixture("default");
  const { db, context } = f.source;
  try {
    await db.mediaProvider.create({
      data: {
        id: "thepiratebay",
        enabled: true,
        seedingPolicy: { kind: "public" },
      },
    });
    const [standard] = await context.providers.withProvider(
      "knaben",
      (client) => client.search({ query: "Workflow Fixture", kind: "movie" }),
    );
    if (!standard) throw new Error("Missing fixture listing");
    const winner = {
      ...standard,
      providerReleaseId: "second-page-winner",
      title: standard.title.replace("1080p", "2160p"),
    };
    const calls: string[] = [];
    const movie = createMovieNetworkFacetV4({
      ...context,
      providers: {
        withProvider: (id, work) =>
          work({
            search: ({ page = 1 }) => {
              calls.push(`${id}:${String(page)}`);
              return Promise.resolve([
                { ...standard, providerId: "thepiratebay" },
              ]);
            },
            ...(id === "knaben"
              ? {
                  searchPage: ({ page = 1 }) => {
                    calls.push(`knaben:${String(page)}`);
                    const candidates =
                      page === 1 ? [standard] : [standard, winner];
                    return Promise.resolve({
                      candidates,
                      listingIds: candidates.map(
                        ({ providerReleaseId }) => providerReleaseId,
                      ),
                      nextPage: page === 1 ? 2 : null,
                    });
                  },
                }
              : {}),
          }),
      },
    });
    const first = await movie.reconcileMovieIntentV4(
      f.input,
      testPlexBindingExecution(),
    );
    expect(first).toMatchObject({
      status: "waiting",
      reason: "provider_deferred",
    });
    expect(calls).toEqual(["knaben:1", "thepiratebay:1"]);
    expect(await db.acquisitionAttempt.count()).toBe(0);
    if (
      !("providerSearchProgress" in first) ||
      first.providerSearchProgress === undefined
    )
      throw new Error("Paging checkpoint missing");
    const continuation = {
      ...f.input,
      providerSearchProgress: first.providerSearchProgress,
    };
    const result = await movie.reconcileMovieIntentV4(
      continuation,
      testPlexBindingExecution(),
    );
    expect(result.status).toBe("acquire");
    expect(result.attemptId).not.toBeNull();
    expect(
      await movie.reconcileMovieIntentV4(
        continuation,
        testPlexBindingExecution(),
      ),
    ).toMatchObject({ status: "acquire", attemptId: result.attemptId });
    expect(calls).toEqual(["knaben:1", "thepiratebay:1", "knaben:2"]);
    expect(await db.acquisitionAttempt.count()).toBe(1);
    expect(await db.acquisitionReservation.count()).toBe(1);
    expect(await db.releaseCandidate.count()).toBe(3);
    expect(
      await db.acquisitionAttempt.findFirstOrThrow({
        include: { release: true },
      }),
    ).toMatchObject({
      release: {
        providerId: "knaben",
        providerReleaseId: winner.providerReleaseId,
      },
    });
  } finally {
    await f.close();
  }
});

test("a ranked movie candidate that loses its seeders at reservation allows the next candidate", async () => {
  const f = await createMovieWorkflowFixture("default");
  const { db, context, profile } = f.source;
  try {
    const { rules } = compileQualityGuide("movie", {
      revision: guides.revision,
      committedAt: guides.committedAt,
      ...guides.sources.movie,
    });
    await db.$transaction(async (tx) => {
      await tx.qualityProfileVersion.create({
        data: { profileId: profile.id, version: 1, rules },
      });
      await tx.qualityProfile.update({
        where: { id: profile.id },
        data: { version: 1, rules },
      });
    });
    await db.mediaProvider.update({
      where: { id: "knaben" },
      data: {
        configuration: {
          selection: {
            priority: 25,
            minimumSeeders: 1,
            delaySeconds: 0,
            bypassAtHighestQuality: false,
          },
        },
      },
    });
    const [source] = await context.providers.withProvider("knaben", (client) =>
      client.search({ query: "Workflow Fixture", kind: "movie" }),
    );
    if (source === undefined) throw new Error("Fixture source missing");
    const fallback = {
      ...source,
      title: "Workflow.Fixture.2020.1080p.WEB-DL.H264-GROUP",
      sizeBytes: 90_000_000,
    };
    const infoHash = randomBytes(20).toString("hex");
    const preferred = {
      ...source,
      infoHash,
      download: {
        kind: "magnet" as const,
        value: `magnet:?xt=urn:btih:${infoHash}`,
      },
      providerReleaseId: "preferred-before-seeders-drop",
      title: "Workflow.Fixture.2020.2160p.WEB-DL.H264-GROUP",
      sizeBytes: 160_000_000,
    };
    const movie = createMovieNetworkFacetV4({
      ...context,
      providers: {
        withProvider: (_id, work) =>
          work({
            search: () => Promise.resolve([]),
            searchPage: ({ page = 1 }) =>
              Promise.resolve(
                page === 1
                  ? {
                      candidates: [preferred, fallback],
                      listingIds: [
                        preferred.providerReleaseId,
                        fallback.providerReleaseId,
                      ],
                      nextPage: 2,
                    }
                  : { candidates: [], listingIds: [], nextPage: null },
              ),
          }),
      },
    });
    const first = await movie.reconcileMovieIntentV4(
      f.input,
      testPlexBindingExecution(),
    );
    expect(first).toMatchObject({
      status: "waiting",
      reason: "provider_deferred",
    });
    if (first.providerSearchProgress === undefined)
      throw new Error("Fixture search checkpoint missing");
    const preferredRow = await db.releaseCandidate.findUniqueOrThrow({
      where: {
        providerId_providerReleaseId: {
          providerId: preferred.providerId,
          providerReleaseId: preferred.providerReleaseId,
        },
      },
    });
    const fallbackRow = await db.releaseCandidate.findUniqueOrThrow({
      where: {
        providerId_providerReleaseId: {
          providerId: fallback.providerId,
          providerReleaseId: fallback.providerReleaseId,
        },
      },
    });
    const ranked = first.providerSearchProgress.paging?.listings.flatMap(
      ({ candidate }) => (candidate === undefined ? [] : [candidate]),
    );
    expect(
      ranked?.find(({ releaseId }) => releaseId === preferredRow.id)?.rank,
    ).toBeGreaterThan(
      ranked?.find(({ releaseId }) => releaseId === fallbackRow.id)?.rank ??
        Infinity,
    );
    const availability = nextProviderAvailability(
      preferredRow.availability,
      { ...preferred, seeders: 0 },
      new Date(),
    );
    if (availability === null)
      throw new Error("Fixture seeders did not change");
    await db.releaseCandidate.update({
      where: { id: preferredRow.id },
      data: { availability },
    });
    const continuation = {
      ...f.input,
      providerSearchProgress: first.providerSearchProgress,
    };
    const result = await movie.reconcileMovieIntentV4(
      continuation,
      testPlexBindingExecution(),
    );
    expect(result).toMatchObject({ status: "acquire" });
    expect(
      await db.acquisitionAttempt.findUniqueOrThrow({
        where: { operationId: f.input.operationId },
      }),
    ).toMatchObject({ id: result.attemptId, releaseId: fallbackRow.id });
  } finally {
    await f.close();
  }
});

test("a cold private tracker login preserves the applied local deadline and later searches page one", async () => {
  const f = await createMovieWorkflowFixture("default");
  const { db, context } = f.source;
  try {
    await db.mediaProvider.update({
      where: { id: "knaben" },
      data: { enabled: false },
    });
    const credential = await db.credential.create({
      data: {
        kind: "provider:privatehd",
        ciphertext: context.cipher.encrypt(
          JSON.stringify({
            username: "synthetic",
            password: "synthetic",
            pid: "synthetic",
          }),
          "provider:privatehd",
        ),
      },
    });
    await db.mediaProvider.create({
      data: { id: "privatehd", enabled: true, credentialId: credential.id },
    });
    const calls: string[] = [];
    const providers = new DatabaseProviderRegistry(
      db,
      context.cipher,
      (url) => {
        calls.push(url.pathname);
        return Promise.resolve(
          Response.json(
            url.pathname.endsWith("/auth")
              ? { token: "synthetic" }
              : { data: [] },
          ),
        );
      },
    );
    const movie = createMovieNetworkFacetV4({ ...context, providers });
    const first = await movie.reconcileMovieIntentV4(
      f.input,
      testPlexBindingExecution(),
    );
    expect(first).toMatchObject({
      status: "waiting",
      reason: "provider_deferred",
    });
    expect(calls).toEqual(["/api/v1/jackett/auth"]);
    expect(
      await db.mediaProvider.findUniqueOrThrow({ where: { id: "privatehd" } }),
    ).toMatchObject({ lastError: null });
    if (
      !("providerSearchProgress" in first) ||
      first.providerSearchProgress === undefined
    )
      throw new Error("Cold tracker omitted its paging checkpoint");
    expect(first.providerSearchProgress.completedProviderIds).toEqual([]);
    await db.providerLease.update({
      where: { providerId: "privatehd" },
      data: { nextAllowedAt: new Date(Date.now() - 1) },
    });
    expect(
      await movie.reconcileMovieIntentV4(
        { ...f.input, providerSearchProgress: first.providerSearchProgress },
        testPlexBindingExecution(),
      ),
    ).toMatchObject({ status: "waiting", reason: "no_acceptable_release" });
    expect(calls).toEqual(["/api/v1/jackett/auth", "/api/v1/jackett/torrents"]);
  } finally {
    await f.close();
  }
});
