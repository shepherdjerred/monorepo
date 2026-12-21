import { describe, expect, test, vi } from "vitest";
import type { FlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";

const readFlag = vi.hoisted(() => vi.fn<FlagConfigSource["get"]>());

vi.mock("@shepherdjerred/feature-flags/config-source.ts", () => ({
  createFlagConfigSource: () => ({ name: "flag" as const, get: readFlag }),
}));

import {
  mergeTrainFirstConfig,
  mergeTrainFirstEnabled,
} from "#src/performance-config.ts";

describe("mergeTrainFirstConfig fail-safe behavior", () => {
  test("returns fresh boolean flag values and fails closed otherwise", async () => {
    for (const [mockResult, expected] of [
      [{ value: true }, { value: true, source: "flag" }],
      [{ value: false }, { value: false, source: "flag" }],
      [undefined, { value: false }],
    ] as const) {
      readFlag.mockResolvedValue(mockResult);
      expect(await mergeTrainFirstConfig()).toMatchObject(expected);
      expect(await mergeTrainFirstEnabled()).toBe(expected.value);
    }

    readFlag.mockRejectedValue(new Error("Flags 503"));
    expect(await mergeTrainFirstConfig()).toMatchObject({ value: false });
    expect(await mergeTrainFirstEnabled()).toBe(false);

    readFlag.mockResolvedValue({ value: "invalid" });
    await expect(mergeTrainFirstConfig()).rejects.toThrow();
    expect(await mergeTrainFirstEnabled()).toBe(false);
  });
});
