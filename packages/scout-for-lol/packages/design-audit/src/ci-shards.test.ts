import { describe, expect, test } from "vitest";
import { CI_SHARD_COUNT, parseCiShardPlan } from "./ci-shards.ts";

describe("parseCiShardPlan", () => {
  test("runs every one of the 16 shards unless told otherwise", () => {
    expect(parseCiShardPlan({})).toEqual({
      count: CI_SHARD_COUNT,
      first: 1,
      last: CI_SHARD_COUNT,
    });
    expect(
      parseCiShardPlan({
        SCOUT_DESIGN_AUDIT_SHARDS: "",
        SCOUT_DESIGN_AUDIT_SHARD_COUNT: "",
      }),
    ).toEqual({ count: CI_SHARD_COUNT, first: 1, last: CI_SHARD_COUNT });
  });

  test("accepts an inclusive range", () => {
    expect(parseCiShardPlan({ SCOUT_DESIGN_AUDIT_SHARDS: "3-5" })).toEqual({
      count: 16,
      first: 3,
      last: 5,
    });
    expect(parseCiShardPlan({ SCOUT_DESIGN_AUDIT_SHARDS: "7-7" })).toEqual({
      count: 16,
      first: 7,
      last: 7,
    });
  });

  test("an unsharded run is one shard of one", () => {
    expect(parseCiShardPlan({ SCOUT_DESIGN_AUDIT_SHARD_COUNT: "1" })).toEqual({
      count: 1,
      first: 1,
      last: 1,
    });
  });

  test.each(["0-3", "5-3", "1-17", "3", "a-b", "1-2-3"])(
    "rejects the range %s",
    (value) => {
      expect(() =>
        parseCiShardPlan({ SCOUT_DESIGN_AUDIT_SHARDS: value }),
      ).toThrow("SCOUT_DESIGN_AUDIT_SHARDS");
    },
  );

  test("a range cannot exceed the shard count", () => {
    expect(() =>
      parseCiShardPlan({
        SCOUT_DESIGN_AUDIT_SHARD_COUNT: "2",
        SCOUT_DESIGN_AUDIT_SHARDS: "1-3",
      }),
    ).toThrow("within 1-2");
  });

  test.each(["0", "17", "two", "1.5"])(
    "rejects the shard count %s",
    (value) => {
      expect(() =>
        parseCiShardPlan({ SCOUT_DESIGN_AUDIT_SHARD_COUNT: value }),
      ).toThrow("SCOUT_DESIGN_AUDIT_SHARD_COUNT");
    },
  );
});
