import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import type { DecisionResult } from "@shepherdjerred/llm-runtime";
import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { MediaRequestCommands } from "#infrastructure/request-commands.ts";
import { readMediaDetail } from "#infrastructure/visibility/media-detail.ts";
import { setMediaUpgradeLock } from "#infrastructure/variants/upgrade-lock.ts";
import { getCatalogVariantSuggestions } from "./suggestions.ts";
import {
  VARIANT_DECISION_MODEL,
  evaluateVariantCandidates,
  type VariantDecisionClient,
} from "./decisions.ts";
import { isUpgradeLocked } from "./acquisition-filter.ts";

let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;

beforeAll(async () => {
  cluster = await startMediaTestPostgres();
});

afterAll(async () => {
  if (cluster !== undefined) await cluster.close();
});

async function seedActorsAndProfile() {
  const db = cluster.database;
  await db.mediaRuntimeState.upsert({
    where: { id: "singleton" },
    create: { id: "singleton", mode: "active", recoveryEpoch: 1 },
    update: { mode: "active", recoveryEpoch: 1 },
  });
  const ownerRow = await db.mediaUser.create({
    data: {
      plexAccountId: `owner-${crypto.randomUUID()}`,
      displayName: "Owner",
      role: "owner",
      plexIdentity: {
        create: {
          serverMachineId: "srv",
          serverAccountId: "1",
          kind: "owner",
          permittedSectionIds: ["1", "2"],
          permittedMediaKinds: ["movie", "series"],
          verifiedAt: new Date(),
        },
      },
    },
  });
  const memberRow = await db.mediaUser.create({
    data: {
      plexAccountId: `member-${crypto.randomUUID()}`,
      displayName: "Member",
      role: "member",
    },
  });
  const owner: MediaActor = {
    id: ownerRow.id,
    plexAccountId: ownerRow.plexAccountId,
    displayName: ownerRow.displayName,
    role: "owner",
    restricted: false,
    version: ownerRow.version,
  };
  const member: MediaActor = {
    id: memberRow.id,
    plexAccountId: memberRow.plexAccountId,
    displayName: memberRow.displayName,
    role: "member",
    restricted: false,
    version: memberRow.version,
  };
  return { db, owner, member };
}

describe("Wave 3B PostgreSQL integration", () => {
  test("persists CatalogVariantSuggestion and serves 7-day cached hits", async () => {
    const db = cluster.database;
    const tmdbId = 78_001;
    const searchTrackers = vi.fn(() =>
      Promise.resolve([
        {
          title: "Blade.Runner.1982.Final.Cut.2160p.REMUX",
          providerId: "privatehd",
        },
        {
          title: "Blade.Runner.1982.Director's.Cut.1080p.BluRay",
          providerId: "knaben",
        },
      ]),
    );

    const fresh = await getCatalogVariantSuggestions({
      db,
      searchTrackers,
      kind: "movie",
      tmdbId,
      title: "Blade Runner",
      year: 1982,
    });
    expect(fresh.cached).toBe(false);
    expect(fresh.suggestions.map((s) => s.label)).toEqual([
      "Director's Cut",
      "Final Cut",
    ]);

    const cached = await getCatalogVariantSuggestions({
      db,
      searchTrackers,
      kind: "movie",
      tmdbId,
      title: "Blade Runner",
      year: 1982,
    });
    expect(cached.cached).toBe(true);
    expect(searchTrackers).toHaveBeenCalledTimes(1);
  });

  test("persists VariantDecisionCache rows and hits cache on subsequent evaluations", async () => {
    const db = cluster.database;
    const tmdbId = 231_601;
    const decide = vi.fn<VariantDecisionClient["decide"]>(() =>
      Promise.resolve({
        model: VARIANT_DECISION_MODEL,
        answers: [
          { type: "predicate", name: "candidate_0", probability: 0.91 },
          { type: "predicate", name: "candidate_1", probability: 0.12 },
        ],
        answerByName: (name) =>
          name === "candidate_0"
            ? { type: "predicate", name: "candidate_0", probability: 0.91 }
            : { type: "predicate", name: "candidate_1", probability: 0.12 },
        usage: {
          inputTokens: 50,
          cachedInputTokens: 0,
          cacheWriteTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          totalTokens: 50,
        },
        catalogCostUsd: 0.0001,
      } satisfies DecisionResult),
    );
    const candidates = [
      {
        candidateKey: "knaben:superfan-1",
        title: "The.Office.US.S01.Peacock.Superfan.1080p",
      },
      {
        candidateKey: "knaben:standard-2",
        title: "The.Office.US.S01.1080p.BluRay",
      },
    ];

    const first = await evaluateVariantCandidates({
      db,
      decisionClient: { decide },
      kind: "series",
      tmdbId,
      title: "The Office",
      year: 2005,
      variant: "Peacock Superfan",
      candidates,
    });
    expect(first.llmCalls).toBe(1);
    expect(first.decisions.map((d) => d.matched)).toEqual([true, false]);

    const second = await evaluateVariantCandidates({
      db,
      decisionClient: { decide },
      kind: "series",
      tmdbId,
      title: "The Office",
      year: 2005,
      variant: "peacock superfan",
      candidates,
    });
    expect(second.llmCalls).toBe(0);
    expect(second.decisions.every((d) => d.cached)).toBe(true);
    expect(decide).toHaveBeenCalledTimes(1);
  });

  test("persists plaintext variant & plexEditionLabel on requests and enforces owner-only upgradeLocked", async () => {
    const { db, owner, member } = await seedActorsAndProfile();
    const movie = await db.mediaItem.create({
      data: {
        kind: "movie",
        tmdbId: 78_902,
        title: "Blade Runner",
        year: 1982,
        availability: "wanted",
      },
    });
    const series = await db.mediaItem.create({
      data: {
        kind: "series",
        tmdbId: 231_602,
        title: "The Office",
        year: 2005,
        availability: "wanted",
      },
    });

    const commands = new MediaRequestCommands(db, {
      keepDays: 30,
      serverMachineId: "srv",
      sections: { movie: "1", series: "2" },
    });
    await commands.createRequest(owner, crypto.randomUUID(), {
      mediaId: movie.id,
      keepingPolicy: "keep",
      subtitleLanguages: [],
      includeSpecials: false,
      variant: "Final Cut",
      plexEditionLabel: "Final Cut",
    });
    await commands.createRequest(owner, crypto.randomUUID(), {
      mediaId: series.id,
      keepingPolicy: "temporary",
      subtitleLanguages: [],
      includeSpecials: false,
      variant: "Peacock Superfan episodes",
    });

    const movieDetail = await readMediaDetail(db, {
      actor: owner,
      mediaId: movie.id,
      expectedKind: "movie",
      plexAccess: {
        serverMachineId: "srv",
        sectionId: "1",
        sectionType: "movie",
      },
      sections: { movie: "1", series: "2" },
      serverMachineId: "srv",
      movieSectionId: "1",
    });
    expect(movieDetail.intent?.variant).toBe("Final Cut");
    expect(movieDetail.intent?.plexEditionLabel).toBe("Final Cut");
    expect(movieDetail.intent?.upgradeLocked).toBe(false);
    expect(movieDetail.requests[0]?.variant).toBe("Final Cut");

    const seriesIntent = await db.mediaIntent.findUniqueOrThrow({
      where: { mediaId_edition: { mediaId: series.id, edition: "default" } },
    });
    expect(seriesIntent.variant).toBe("Peacock Superfan episodes");
    expect(seriesIntent.plexEditionLabel).toBeNull();

    // Without a published asset, upgradeLocked does not block initial acquisition.
    await expect(
      setMediaUpgradeLock(db, member, movie.id, true),
    ).rejects.toThrow(MediaError);
    const locked = await setMediaUpgradeLock(db, owner, movie.id, true);
    expect(locked.upgradeLocked).toBe(true);
    expect(await isUpgradeLocked(db, movie.id)).toBe(false);

    // Once a current asset exists, upgradeLocked skips automatic upgrades cleanly.
    const asset = await db.libraryAsset.create({
      data: {
        path: `/movies/Blade Runner (1982) {tmdb-78902} {edition-Final Cut}/Blade Runner (1982) {tmdb-78902} {edition-Final Cut}-${crypto.randomUUID()}.mkv`,
        sizeBytes: 2048n,
        checksum: "c".repeat(64),
        properties: { releaseId: "fixture" },
        owned: true,
        ownershipEpoch: 1,
        state: "published",
        variant: "Final Cut",
        plexEditionLabel: "Final Cut",
        upgradeLocked: true,
        coverage: { create: { mediaId: movie.id, current: true } },
      },
    });
    expect(await isUpgradeLocked(db, movie.id)).toBe(true);

    const unlocked = await setMediaUpgradeLock(db, owner, movie.id, false);
    expect(unlocked.upgradeLocked).toBe(false);
    expect(await isUpgradeLocked(db, movie.id)).toBe(false);
    const updatedAsset = await db.libraryAsset.findUniqueOrThrow({
      where: { id: asset.id },
    });
    expect(updatedAsset.upgradeLocked).toBe(false);
  });
});
