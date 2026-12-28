import { expect, test, vi } from "vitest";
import { IntegrationError } from "#integrations/http.ts";
import type { SubtitleSearch } from "#domain/subtitle-maintenance/provider.ts";
import { automationTestHarness } from "#testing/automation.ts";
import {
  defaultSources,
  searchSubtitleProviders,
  type SubtitleSourceLoader,
} from "./providers.ts";

const h = automationTestHarness();
const none = () => Promise.resolve(null);
const busy = {
  status: "waiting",
  subtitleId: null,
  reason: "subtitle_provider_busy",
};
const limited = { status: "waiting", subtitleId: null, reason: "rate-limited" };

async function fixture(...ids: string[]) {
  const db = h.database();
  const all = Object.keys(defaultSources);
  await db.providerLease.deleteMany({ where: { providerId: { in: all } } });
  await db.mediaProvider.updateMany({
    where: { id: { in: all } },
    data: { enabled: false },
  });
  for (const id of ids) {
    await db.mediaProvider.upsert({
      where: { id },
      create: { id, enabled: true },
      update: { enabled: true, lastError: null, configuration: {} },
    });
  }
  const cooldown = (providerId: string, seconds: number) =>
    db.providerLease.create({
      data: {
        providerId,
        nextAllowedAt: new Date(Date.now() + seconds * 1000),
      },
    });
  const search = (
    sources: Readonly<Record<string, SubtitleSourceLoader>>,
    target: Partial<SubtitleSearch> = {},
  ) =>
    searchSubtitleProviders(
      h.context(),
      {
        operationId: crypto.randomUUID(),
        query: "Fixture",
        language: "en",
        sourceFilename: "Fixture.mkv",
        ...target,
      },
      sources,
      (_source, providerId) =>
        Promise.resolve({
          status: "found",
          subtitleId: providerId,
          reason: null,
        }),
    );
  return { db, cooldown, search };
}

test("six simultaneous searches admit one lookup and defer five without reporting a provider error", async () => {
  const f = await fixture("subf2m");
  const subf2m = vi.fn(none);
  const results = await Promise.all(
    Array.from({ length: 6 }, () => f.search({ subf2m })),
  );
  expect(subf2m).toHaveBeenCalledTimes(1);
  expect(
    results.filter((r) => r.reason === "matching_subtitles_not_found"),
  ).toHaveLength(1);
  const deferred = results.filter((r) => r.reason === busy.reason);
  expect(deferred).toHaveLength(5);
  for (const result of deferred) {
    expect(result).toMatchObject(busy);
    expect(Number.isInteger(result.retryAfterSeconds)).toBe(true);
    expect(result.retryAfterSeconds).toBeGreaterThan(0);
    expect(result.retryAfterSeconds).toBeLessThanOrEqual(300);
  }
  expect(
    await f.db.mediaProvider.findUniqueOrThrow({ where: { id: "subf2m" } }),
  ).toMatchObject({ lastError: null });
  expect(await f.search({ subf2m })).toMatchObject(busy);
  await f.db.providerLease.update({
    where: { providerId: "subf2m" },
    data: { nextAllowedAt: new Date(0) },
  });
  expect(await f.search({ subf2m })).toMatchObject({
    reason: "matching_subtitles_not_found",
  });
  expect(subf2m).toHaveBeenCalledTimes(2);
});

test("the earliest available provider decides the delay, respecting its live owner and cooldown", async () => {
  const f = await fixture("opensubtitles", "subf2m");
  await f.cooldown("opensubtitles", 7500);
  expect(await f.search({ opensubtitles: none })).toEqual({
    ...busy,
    retryAfterSeconds: 3600,
  });
  const lease = await f.db.providerLease.create({
    data: {
      providerId: "subf2m",
      ownerId: crypto.randomUUID(),
      leaseUntil: new Date(Date.now() + 180_000),
      nextAllowedAt: new Date(Date.now() + 60_000),
    },
  });
  const result = await f.search({ opensubtitles: none, subf2m: none });
  expect(result).toMatchObject(busy);
  expect(result.retryAfterSeconds).toBeGreaterThan(60);
  expect(result.retryAfterSeconds).toBeLessThanOrEqual(180);
  expect(
    await f.db.providerLease.findUniqueOrThrow({
      where: { providerId: "subf2m" },
    }),
  ).toEqual(lease);
});

test("a busy English search leaves all Chinese provider leases untouched", async () => {
  const f = await fixture("assrt", "subhd", "zimuku", "subf2m");
  await f.cooldown("subf2m", 120);
  const result = await f.search(defaultSources, {
    scoreReferenceV1: {
      schemaVersion: 1,
      kind: "movie",
      title: "Fixture",
      year: 2026,
      season: null,
      episode: null,
      sourceFilename: "Fixture.mkv",
      quality: null,
      videoCodec: null,
      audioCodec: null,
      imdbId: null,
      tmdbId: null,
      edition: "default",
    },
  });
  expect(result).toMatchObject(busy);
  expect(
    await f.db.providerLease.findMany({ select: { providerId: true } }),
  ).toEqual([{ providerId: "subf2m" }]);
  for (const id of ["assrt", "subhd", "zimuku"]) await f.cooldown(id, 240);
  const chinese = await f.search(defaultSources, { language: "zh-CN" });
  expect(chinese).toMatchObject(busy);
  expect(chinese.retryAfterSeconds).toBeGreaterThan(120);
});

test("unsupported real adapters skip leases and injected adapters retain their own capabilities", async () => {
  const f = await fixture("assrt", "subhd", "zimuku", "subf2m");
  expect(await f.search(defaultSources, { language: "fr" })).toMatchObject({
    reason: "matching_subtitles_not_found",
  });
  for (const target of [
    { language: "en" },
    { language: "zh-CN", forced: true },
  ])
    expect(await f.search(defaultSources, target)).toEqual({
      status: "waiting",
      subtitleId: null,
      reason: "unsupported-target",
    });
  expect(await f.db.providerLease.count()).toBe(0);
  await f.cooldown("assrt", 90);
  const subf2m = vi.fn(() =>
    Promise.resolve({
      bytes: new Uint8Array(),
      filename: "Fixture.srt",
      description: "Fixture",
      actualLanguage: "zh-Hans",
      forced: false,
      hearingImpaired: false,
    }),
  );
  expect(
    await f.search({ assrt: none, subf2m }, { language: "zh-Hans" }),
  ).toEqual({
    status: "found",
    subtitleId: "subf2m",
    reason: null,
  });
  expect(subf2m).toHaveBeenCalledOnce();
});

test("a skipped adapter cannot hide a capable provider's lease or search outcome", async () => {
  const f = await fixture("opensubtitles", "subf2m");
  await f.cooldown("opensubtitles", 120);
  const target = { hearingImpaired: "required" } as const;
  expect(await f.search(defaultSources, target)).toMatchObject(busy);
  await f.db.providerLease.delete({ where: { providerId: "opensubtitles" } });
  const result = await f.search(
    { ...defaultSources, opensubtitles: none },
    target,
  );
  expect(result.reason).toBe("matching_subtitles_not_found");
  expect(
    await f.db.providerLease.findUnique({ where: { providerId: "subf2m" } }),
  ).toBeNull();
});

test("busy providers never cause a fast retry after a miss, throttle or uncertain download", async () => {
  const f = await fixture("opensubtitles", "assrt", "subhd", "zimuku");
  await f.cooldown("opensubtitles", 120);
  expect(await f.search({ opensubtitles: none, assrt: none })).toEqual({
    status: "waiting",
    subtitleId: null,
    reason: "matching_subtitles_not_found",
  });
  const subhd = vi.fn(() =>
    Promise.reject(new IntegrationError("subhd", "rate-limited", 429, 120)),
  );
  expect(await f.search({ opensubtitles: none, subhd })).toEqual(limited);
  expect(await f.search({ opensubtitles: none, subhd })).toEqual(limited);
  expect(subhd).toHaveBeenCalledOnce();
  expect(
    await f.db.mediaProvider.findUniqueOrThrow({ where: { id: "subhd" } }),
  ).toMatchObject({ lastError: "rate-limited" });
  expect(
    await f.search({
      opensubtitles: none,
      zimuku: () =>
        Promise.reject(new IntegrationError("zimuku", "outcome-unknown")),
    }),
  ).toEqual({
    status: "blocked",
    subtitleId: null,
    reason: "subtitle_download_outcome_unknown",
  });
});

test("a full daily download quota wins even during local cooldown", async () => {
  const f = await fixture("opensubtitles");
  await f.db.mediaProvider.update({
    where: { id: "opensubtitles" },
    data: { configuration: { dailyDownloadLimit: 1 } },
  });
  await f.db.applicationEvent.create({
    data: {
      kind: "subtitle_download_requested",
      payload: { providerId: "opensubtitles" },
    },
  });
  const opensubtitles = vi.fn(none);
  await f.cooldown("opensubtitles", 30);
  expect(await f.search({ opensubtitles })).toEqual(limited);
  await f.db.providerLease.delete({ where: { providerId: "opensubtitles" } });
  expect(await f.search({ opensubtitles })).toEqual(limited);
  expect(opensubtitles).not.toHaveBeenCalled();
});

test("non-quota subtitle providers ignore dailyDownloadLimit and WAF interaction-required applies a 30-minute cooldown", async () => {
  const f = await fixture("subf2m", "zimuku", "assrt");
  for (const id of ["subf2m", "zimuku", "assrt"]) {
    await f.db.mediaProvider.update({
      where: { id },
      data: { configuration: { dailyDownloadLimit: 1 } },
    });
    await f.db.applicationEvent.create({
      data: {
        kind: "subtitle_download_requested",
        payload: { providerId: id },
      },
    });
  }
  const subf2m = vi.fn(none);
  const assrt = vi.fn(none);
  const zimuku = vi.fn(() =>
    Promise.reject(new IntegrationError("zimuku", "interaction-required")),
  );
  expect(await f.search({ subf2m, assrt, zimuku })).toEqual({
    status: "waiting",
    subtitleId: null,
    reason: "interaction-required",
  });
  expect(subf2m).toHaveBeenCalledOnce();
  expect(assrt).toHaveBeenCalledOnce();
  expect(zimuku).toHaveBeenCalledOnce();
  const lease = await f.db.providerLease.findUniqueOrThrow({
    where: { providerId: "zimuku" },
  });
  const remainingMs = lease.nextAllowedAt.getTime() - Date.now();
  expect(remainingMs).toBeGreaterThan(29 * 60_000);
  expect(remainingMs).toBeLessThanOrEqual(30 * 60_000 + 5000);
});
