import { describe, expect, it } from "vitest";
import {
  MAX_OVERLAP_LINEAGE_DEPTH,
  planDailyChannels,
} from "./discord-archive-planner.ts";

const DUE = MAX_OVERLAP_LINEAGE_DEPTH;

describe("planDailyChannels", () => {
  it("overlaps every channel below the lineage limit", () => {
    const plan = planDailyChannels(
      [
        { channelId: "1", lineageDepth: 1 },
        { channelId: "2", lineageDepth: DUE - 1 },
      ],
      3,
    );
    expect([...plan.actions]).toEqual([
      ["1", "overlap"],
      ["2", "overlap"],
    ]);
    expect(plan.refreshChannelIds).toEqual([]);
    expect(plan.deferredChannelIds).toEqual([]);
  });

  it("refreshes every due channel when the budget covers them", () => {
    const plan = planDailyChannels(
      [
        { channelId: "1", lineageDepth: DUE },
        { channelId: "2", lineageDepth: DUE + 3 },
        { channelId: "3", lineageDepth: 2 },
      ],
      10_000,
    );
    expect(plan.refreshChannelIds).toEqual(["2", "1"]);
    expect(plan.deferredChannelIds).toEqual([]);
    expect(plan.actions.get("3")).toBe("overlap");
  });

  it("defers due channels over budget, deepest lineage first then channel ID", () => {
    const plan = planDailyChannels(
      [
        { channelId: "30", lineageDepth: DUE },
        { channelId: "20", lineageDepth: DUE },
        { channelId: "100", lineageDepth: DUE },
        { channelId: "5", lineageDepth: DUE + 2 },
      ],
      2,
    );
    expect(plan.refreshChannelIds).toEqual(["5", "20"]);
    expect(plan.deferredChannelIds).toEqual(["30", "100"]);
    expect(plan.actions.get("30")).toBe("overlap");
    expect(plan.actions.get("100")).toBe("overlap");
  });

  it("compares channel IDs numerically, not lexically", () => {
    const plan = planDailyChannels(
      [
        { channelId: "9", lineageDepth: DUE },
        { channelId: "10", lineageDepth: DUE },
      ],
      1,
    );
    expect(plan.refreshChannelIds).toEqual(["9"]);
  });

  it("always backfills channels with no baseline and charges them to the budget first", () => {
    const plan = planDailyChannels(
      [
        { channelId: "1", lineageDepth: undefined },
        { channelId: "2", lineageDepth: undefined },
        { channelId: "3", lineageDepth: DUE + 5 },
      ],
      1,
    );
    expect(plan.newBackfillChannelIds).toEqual(["1", "2"]);
    expect(plan.refreshChannelIds).toEqual([]);
    expect(plan.deferredChannelIds).toEqual(["3"]);
    expect(plan.actions.get("1")).toBe("backfill");
    expect(plan.actions.get("2")).toBe("backfill");
    expect(plan.actions.get("3")).toBe("overlap");
  });

  it("is deterministic regardless of input order", () => {
    const channels = [
      { channelId: "4", lineageDepth: DUE },
      { channelId: "2", lineageDepth: DUE + 1 },
      { channelId: "3", lineageDepth: DUE },
      { channelId: "1", lineageDepth: undefined },
    ];
    const forward = planDailyChannels(channels, 2);
    const reversed = planDailyChannels(channels.toReversed(), 2);
    expect(reversed.refreshChannelIds).toEqual(forward.refreshChannelIds);
    expect(reversed.deferredChannelIds).toEqual(forward.deferredChannelIds);
    expect(reversed.newBackfillChannelIds).toEqual(
      forward.newBackfillChannelIds,
    );
  });

  it("rejects a non-positive or fractional budget", () => {
    expect(() => planDailyChannels([], 0)).toThrow(/positive integer/);
    expect(() => planDailyChannels([], 1.5)).toThrow(/positive integer/);
  });
});
