import { describe, expect, test } from "vitest";
import { CI_SHARD_COUNT, parseCiShardRange } from "./ci-shards.ts";

describe("parseCiShardRange", () => {
  test("runs every shard unless a range is given", () => {
    expect(parseCiShardRange(undefined)).toEqual({
      first: 1,
      last: CI_SHARD_COUNT,
    });
    expect(parseCiShardRange("")).toEqual({ first: 1, last: CI_SHARD_COUNT });
  });

  test("accepts an inclusive range", () => {
    expect(parseCiShardRange("3-5")).toEqual({ first: 3, last: 5 });
    expect(parseCiShardRange("7-7")).toEqual({ first: 7, last: 7 });
    expect(parseCiShardRange("1-16")).toEqual({ first: 1, last: 16 });
  });

  test.each(["0-3", "5-3", "1-17", "3", "a-b", "1-2-3"])(
    "rejects %s",
    (value) => {
      expect(() => parseCiShardRange(value)).toThrow(
        "SCOUT_DESIGN_AUDIT_SHARDS",
      );
    },
  );
});
