import { describe, expect, test } from "vitest";
import { createBehaviorConfig } from "@shepherdjerred/orange/config.ts";
import { DAY_MS, loadChronoPage, utcDayKey } from "./selection.ts";
import { createFixtureHnUpstream } from "@shepherdjerred/orange/server/hn-upstream/fixture.ts";
import type { UpstreamStory } from "@shepherdjerred/orange/server/hn-upstream/types.ts";
import { runRankSnapshot } from "./rank-snapshot.ts";
import { MemoryHnStore } from "@shepherdjerred/orange/server/store-memory.ts";
import type { UpsertStoryRankInput } from "@shepherdjerred/orange/server/store-types.ts";

const DAY_START = Date.UTC(2026, 11, 23);

function row(
  itemId: number,
  frontPageMs: number | null,
  score: number,
  currentRank: number | null = null,
): UpsertStoryRankInput {
  return {
    itemId,
    title: `Story ${String(itemId)}`,
    url: null,
    domain: null,
    by: "alice",
    storyTime: new Date((frontPageMs ?? DAY_START) - 3_600_000),
    // Peak rank must not matter: the best-scoring stories have the worst.
    rank: frontPageMs === null ? 60 : 30,
    currentRank,
    score,
    descendants: 0,
    frontPageAt: frontPageMs === null ? null : new Date(frontPageMs),
  };
}

/** `count` stories spread evenly over a whole UTC day, scoring 1..count. */
function fullDay(startMs: number, count: number, firstId: number) {
  const step = (DAY_MS - 60_000) / (count - 1);
  return Array.from({ length: count }, (_, i) =>
    row(firstId + i, startMs + Math.floor(i * step), i + 1),
  );
}

async function storeWith(rows: readonly UpsertStoryRankInput[]) {
  const store = new MemoryHnStore();
  await store.upsertStoryRankSnapshots(rows, true);
  return store;
}

function scores(page: Awaited<ReturnType<typeof loadChronoPage>>) {
  return page.days.map((day) => day.stories.map(({ score }) => score));
}

describe("daily selection", () => {
  test("keeps each day's highest-scoring stories, newest first", async () => {
    const store = await storeWith([
      ...fullDay(DAY_START, 40, 100),
      ...fullDay(DAY_START - DAY_MS, 40, 200),
      row(999, null, 5000),
    ]);
    const top10 = await loadChronoPage(store, {
      filter: "top10",
      beforeDay: null,
    });
    const best = [40, 39, 38, 37, 36, 35, 34, 33, 32, 31];
    expect(top10.days.map((d) => d.day)).toEqual(["2026-12-23", "2026-12-22"]);
    expect(scores(top10)).toEqual([best, best]);
    const top20 = await loadChronoPage(store, {
      filter: "top20",
      beforeDay: null,
    });
    expect(top20.days[0]?.stories).toHaveLength(20);
    const half = await loadChronoPage(store, {
      filter: "top50pct",
      beforeDay: null,
    });
    expect(half.days[0]?.stories).toHaveLength(20);
    const all = await loadChronoPage(store, { filter: "all", beforeDay: null });
    expect(all.days[0]?.stories).toHaveLength(40);
  });

  test("keeps every story tied at the cut-off", async () => {
    const tied = fullDay(DAY_START, 24, 1).map((r) => ({ ...r, score: 7 }));
    const page = await loadChronoPage(await storeWith(tied), {
      filter: "top10",
      beforeDay: null,
    });
    expect(page.days[0]?.stories).toHaveLength(24);
  });

  test("shows proportionally fewer stories for a day in progress", async () => {
    // 12 hours of the day: half of the top 10.
    const rows = Array.from({ length: 25 }, (_, i) =>
      row(i + 1, DAY_START + i * 1_800_000, i + 1),
    );
    const page = await loadChronoPage(await storeWith(rows), {
      filter: "top10",
      beforeDay: null,
    });
    expect(scores(page)).toEqual([[25, 24, 23, 22, 21]]);
  });

  test("splits days at midnight UTC", async () => {
    const page = await loadChronoPage(
      await storeWith([row(1, DAY_START - 1, 5), row(2, DAY_START, 5)]),
      { filter: "all", beforeDay: null },
    );
    expect(page.days.map((d) => [d.day, d.stories.length])).toEqual([
      ["2026-12-23", 1],
      ["2026-12-22", 1],
    ]);
  });

  test("groups days by the requested IANA timezone", async () => {
    // 2026-12-23 02:00 UTC is still 2026-12-22 18:00 in America/Los_Angeles (UTC-8),
    // while 2026-12-23 10:00 UTC is 2026-12-23 02:00 in America/Los_Angeles.
    const earlyUtc = Date.UTC(2026, 11, 23, 2, 0);
    const laterUtc = Date.UTC(2026, 11, 23, 10, 0);
    const page = await loadChronoPage(
      await storeWith([row(1, earlyUtc, 5), row(2, laterUtc, 5)]),
      { filter: "all", beforeDay: null, timeZone: "America/Los_Angeles" },
    );
    expect(page.days.map((d) => [d.day, d.stories.length])).toEqual([
      ["2026-12-23", 1],
      ["2026-12-22", 1],
    ]);
  });

  test("homepage holds only stories on the front page now", async () => {
    const store = await storeWith([
      row(1, DAY_START, 5, 3),
      row(2, DAY_START, 5, null),
      row(3, null, 5, 45),
    ]);
    const page = await loadChronoPage(store, {
      filter: "homepage",
      beforeDay: null,
    });
    expect(page.days.flatMap((d) => d.stories.map((s) => s.itemId))).toEqual([
      1,
    ]);
    expect(page.nextBeforeDay).toBeNull();
  });
});

test("pages whole days without gaps or repeats, across empty days", async () => {
  const offsets = [0, 1, 2, 9, 10, 11];
  const store = await storeWith(
    offsets.flatMap((offset, i) =>
      fullDay(DAY_START - offset * DAY_MS, 12, i * 100),
    ),
  );
  const seen: string[] = [];
  let beforeDay: string | null = null;
  do {
    const page = await loadChronoPage(store, { filter: "all", beforeDay });
    expect(page.days.length).toBeGreaterThan(0);
    seen.push(...page.days.map((d) => d.day));
    beforeDay = page.nextBeforeDay;
  } while (beforeDay !== null);
  expect(seen).toEqual(
    offsets.map((offset) => utcDayKey(new Date(DAY_START - offset * DAY_MS))),
  );
});

function story(id: number, timeMs: number, score: number): UpstreamStory {
  return {
    id,
    title: `Story ${String(id)}`,
    url: null,
    domain: null,
    by: "alice",
    score,
    descendants: 0,
    time: Math.floor(timeMs / 1000),
    itemType: "story",
    dead: false,
    textBlocks: [],
  };
}

describe("rank snapshot", () => {
  test("fills each thin day once and refreshes stories that left the top", async () => {
    const store = new MemoryHnStore();
    const now = Date.now();
    const fetchedDays: string[] = [];
    let score = 50;
    const deps = {
      store,
      behavior: createBehaviorConfig(false),
      upstream: {
        ...createFixtureHnUpstream(),
        getTopStoryIds: () => Promise.resolve([]),
        getStoriesByIds: (ids: readonly number[]) =>
          Promise.resolve(ids.map((id) => story(id, now, score))),
        getTopStoriesByDay: (day: string, limit: number) => {
          fetchedDays.push(day);
          const start = Date.parse(day);
          return Promise.resolve(
            Array.from({ length: limit }, (_, i) =>
              story(start / 100_000 + i, start + i * 1000, i),
            ),
          );
        },
      },
    };
    await store.upsertStoryRankSnapshots([row(7, now - 1000, 10)], true);

    const first = await runRankSnapshot(deps);
    expect(new Set(fetchedDays).size).toBe(14);
    expect(fetchedDays).not.toContain(utcDayKey(new Date(now)));
    expect(first.backfilled).toBe(14 * 80);
    score = 90;
    const second = await runRankSnapshot(deps);
    expect(fetchedDays).toHaveLength(14);
    expect(second.backfilled).toBe(0);

    const tracked = await store.listTrackedStories(5000);
    const fallen = tracked.find((r) => r.itemId === 7);
    expect(fallen?.score).toBe(90);
    expect(fallen?.currentRank).toBeNull();
    expect(fallen?.frontPageAt?.getTime()).toBe(now - 1000);
  });
});
