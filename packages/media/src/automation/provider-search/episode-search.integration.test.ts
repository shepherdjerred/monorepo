import { expect, test } from "vitest";
import { StoredCandidateSchema } from "#automation/providers.ts";
import { PROVIDER_SEARCH_WINDOW_MS } from "#shared/acquisition/provider-search.ts";
import { automationTestHarness } from "#testing/automation.ts";
import { searchEpisodeProviders } from "./episode-search.ts";
import { SearchPageCache } from "./page-cache.ts";

const { context, database, fixture } = automationTestHarness();

test("an episode delayed beyond the search pass gets one generation-bound recheck", async () => {
  const f = await fixture("123", { kind: "episode" });
  const db = database();
  const ctx = context();
  const now = new Date();
  ctx.now = () => now;
  const source = StoredCandidateSchema.parse(f.source);
  ctx.providers = {
    withProvider: async (_id, work) =>
      await work({ search: () => Promise.resolve([source]) }),
  };
  const eligibleAt = now.getTime() + PROVIDER_SEARCH_WINDOW_MS + 60_000;
  const search = (deadline: number) =>
    searchEpisodeProviders({
      context: ctx,
      operation: f.input,
      providers: [{ id: "knaben", credentialId: null, configuration: {} }],
      criteria: { episode: f.media.id },
      search: { query: "Example series S01E01", kind: "tv" },
      assertAuthority: () => Promise.resolve(),
      assess: () =>
        Promise.resolve({
          candidate: {
            releaseId: f.release.id,
            rank: 0,
            score: 0,
            priority: 0,
          },
          eligibleAt: deadline,
        }),
    });

  expect(await search(eligibleAt)).toEqual([]);
  expect(await search(eligibleAt)).toEqual([]);
  await db.mediaIntent.update({
    where: { mediaId_edition: { mediaId: f.media.id, edition: "default" } },
    data: { generation: { increment: 1 } },
  });
  expect(await search(eligibleAt + 60_000)).toEqual([]);
  const wakeups = await db.operation.findMany({
    where: { targetId: f.media.id, kind: "reconcile_media" },
    include: { outbox: true },
  });
  expect(wakeups).toHaveLength(1);
  expect(wakeups[0]).toMatchObject({
    payload: { mediaId: f.media.id, generation: f.input.generation },
    outbox: { availableAt: new Date(eligibleAt) },
  });
});

test("episodes of one show ask a tracker their shared question once", async () => {
  const f = await fixture("124", { kind: "episode" });
  const ctx = context();
  const now = new Date();
  ctx.now = () => now;
  ctx.searchPages = new SearchPageCache();
  let reads = 0;
  ctx.providers = {
    withProvider: async (_id, work) =>
      await work({
        search: () => {
          reads++;
          return Promise.resolve([StoredCandidateSchema.parse(f.source)]);
        },
      }),
  };
  const search = (episode: string, query: string) =>
    searchEpisodeProviders({
      context: ctx,
      operation: { ...f.input, operationId: crypto.randomUUID() },
      providers: [{ id: "knaben", credentialId: null, configuration: {} }],
      criteria: { episode },
      search: { query, kind: "tv" },
      assertAuthority: () => Promise.resolve(),
      assess: () =>
        Promise.resolve({
          candidate: {
            releaseId: f.release.id,
            rank: 0,
            score: 0,
            priority: 0,
          },
        }),
    });

  expect(await search("first", "Example series")).toEqual([f.release.id]);
  expect(await search("second", "Example series")).toEqual([f.release.id]);
  expect(reads).toBe(1);
  expect(await search("first", "Another series")).toEqual([f.release.id]);
  expect(reads).toBe(2);
});
