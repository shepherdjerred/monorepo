import type { StoreContractCase } from "@shepherdjerred/test-postgres/contract";
import { expect } from "vitest";
import type { HnStore } from "@shepherdjerred/orange/server/store-types.ts";

type HnStoreContractCase = StoreContractCase<HnStore>;

export const chronoContractCases: readonly HnStoreContractCase[] = [
  {
    title:
      "[order] upsertStoryRankSnapshots preserves bestRank and earliest frontPageAt and clears omitted currentRanks",
    async run(h) {
      const t1 = new Date("2026-07-10T09:00:00.000Z");
      const t2 = new Date("2026-07-10T10:00:00.000Z");
      const t3 = new Date("2026-07-10T11:00:00.000Z");

      const inserted = await h.store.upsertStoryRankSnapshots(
        [
          {
            itemId: 10,
            title: "Older story",
            url: "https://a.example",
            domain: "a.example",
            by: "a",
            storyTime: t1,
            rank: 5,
            currentRank: 5,
            score: 100,
            descendants: 40,
            frontPageAt: t1,
          },
          {
            itemId: 20,
            title: "Newer story",
            url: "https://b.example",
            domain: "b.example",
            by: "b",
            storyTime: t2,
            rank: 2,
            currentRank: 2,
            score: 200,
            descendants: 80,
            frontPageAt: t2,
          },
        ],
        false,
      );
      expect(inserted).toBe(2);

      await h.store.upsertStoryRankSnapshots(
        [
          {
            itemId: 10,
            title: "Older story updated",
            url: "https://a.example",
            domain: "a.example",
            by: "a",
            storyTime: t1,
            rank: 12,
            currentRank: 12,
            score: 150,
            descendants: 60,
            frontPageAt: t3,
          },
        ],
        true,
      );

      const tracked = await h.store.listTrackedStories(10);
      expect(tracked.map((s) => s.itemId)).toEqual([20, 10]);
      const story10 = tracked.find((s) => s.itemId === 10);
      expect(story10?.bestRank).toBe(5);
      expect(story10?.currentRank).toBe(12);
      expect(story10?.frontPageAt?.getTime()).toBe(t1.getTime());

      const story20 = tracked.find((s) => s.itemId === 20);
      expect(story20?.currentRank).toBeNull();

      const currentTop15 = await h.store.listCurrentFrontPageStories(15);
      expect(currentTop15.map((s) => s.itemId)).toEqual([10]);
      const currentTop5 = await h.store.listCurrentFrontPageStories(5);
      expect(currentTop5).toEqual([]);

      const bestRanks = await h.store.getBestRanksByIds([10, 20, 999]);
      expect(bestRanks.get(10)).toBe(5);
      expect(bestRanks.get(20)).toBe(2);
      expect(bestRanks.has(999)).toBe(false);
    },
  },
  {
    title:
      "[time] listFrontPageStories uses half-open [from, to) window and latestFrontPageAt respects strict before bound",
    async run(h) {
      const t1 = new Date("2026-07-10T09:00:00.000Z");
      const t2 = new Date("2026-07-10T10:00:00.000Z");
      const t3 = new Date("2026-07-10T11:00:00.000Z");

      await h.store.upsertStoryRankSnapshots(
        [
          {
            itemId: 101,
            title: "At t1",
            url: null,
            domain: null,
            by: "a",
            storyTime: t1,
            rank: 1,
            currentRank: 1,
            score: 50,
            descendants: 5,
            frontPageAt: t1,
          },
          {
            itemId: 102,
            title: "At t2",
            url: null,
            domain: null,
            by: "b",
            storyTime: t2,
            rank: 3,
            currentRank: 3,
            score: 70,
            descendants: 8,
            frontPageAt: t2,
          },
          {
            itemId: 103,
            title: "At t3",
            url: null,
            domain: null,
            by: "c",
            storyTime: t3,
            rank: 4,
            currentRank: 4,
            score: 90,
            descendants: 9,
            frontPageAt: t3,
          },
        ],
        false,
      );

      const window = await h.store.listFrontPageStories(t1, t3);
      expect(window.map((s) => s.itemId).toSorted((a, b) => a - b)).toEqual([
        101, 102,
      ]);

      const latestAll = await h.store.latestFrontPageAt(null);
      expect(latestAll?.getTime()).toBe(t3.getTime());
      const latestBeforeT3 = await h.store.latestFrontPageAt(t3);
      expect(latestBeforeT3?.getTime()).toBe(t2.getTime());
      expect(await h.store.latestFrontPageAt(t1)).toBeNull();
    },
  },
  {
    title:
      "[page] listTrackedStories honors limit and mute filters enforce tenant-scoped removal",
    async run(h) {
      const acc1 = await h.store.upsertAccountLogin({
        hnUsername: "muter1",
        encryptedHnCookie: '{"v":1}',
        hnKarma: 1,
      });
      const acc2 = await h.store.upsertAccountLogin({
        hnUsername: "muter2",
        encryptedHnCookie: '{"v":1}',
        hnKarma: 1,
      });

      const f1 = await h.store.addMuteFilter(acc1.id, "KEYWORD", "crypto");
      expect(await h.store.listMuteFilters(acc1.id)).toHaveLength(1);
      expect(await h.store.removeMuteFilter(acc2.id, f1.id)).toBe(false);
      expect(await h.store.removeMuteFilter(acc1.id, f1.id)).toBe(true);
      expect(await h.store.removeMuteFilter(acc1.id, f1.id)).toBe(false);

      const base = Date.UTC(2026, 7, 1, 0, 0, 0);
      await h.store.upsertStoryRankSnapshots(
        [1, 2, 3].map((n) => ({
          itemId: n,
          title: `Story ${String(n)}`,
          url: null,
          domain: null,
          by: "u",
          storyTime: new Date(base + n * 60_000),
          rank: n,
          currentRank: n,
          score: n * 10,
          descendants: n,
          frontPageAt: new Date(base + n * 60_000),
        })),
        false,
      );
      const top2 = await h.store.listTrackedStories(2);
      expect(top2.map((s) => s.itemId)).toEqual([3, 2]);
    },
  },
];
