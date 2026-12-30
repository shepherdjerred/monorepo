import { describe, expect, test, vi } from "vitest";
import type { FlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";

const readFlag = vi.hoisted(() => vi.fn<FlagConfigSource["get"]>());

vi.mock("@shepherdjerred/feature-flags/config-source.ts", () => ({
  createFlagConfigSource: () => ({ name: "flag" as const, get: readFlag }),
}));

import {
  mergeTrainBrowserGateConfig,
  mergeTrainBrowserGateEnabled,
  mergeTrainFirstConfig,
  mergeTrainFirstEnabled,
  mergeTrainImageSmokeConfig,
  mergeTrainImageSmokeEnabled,
} from "#src/performance-config.ts";

describe("merge-train kill-switch flag fail-safe behavior", () => {
  test.each([
    {
      name: "mergeTrainFirst",
      readConfig: mergeTrainFirstConfig,
      readEnabled: mergeTrainFirstEnabled,
    },
    {
      name: "mergeTrainBrowserGate",
      readConfig: mergeTrainBrowserGateConfig,
      readEnabled: mergeTrainBrowserGateEnabled,
    },
    {
      name: "mergeTrainImageSmoke",
      readConfig: mergeTrainImageSmokeConfig,
      readEnabled: mergeTrainImageSmokeEnabled,
    },
  ])(
    "$name returns fresh boolean flag values and fails closed otherwise",
    async ({ readConfig, readEnabled }) => {
      for (const [mockResult, expected] of [
        [{ value: true }, { value: true, source: "flag" }],
        [{ value: false }, { value: false, source: "flag" }],
        [undefined, { value: false }],
      ] as const) {
        readFlag.mockResolvedValue(mockResult);
        expect(await readConfig()).toMatchObject(expected);
        expect(await readEnabled()).toBe(expected.value);
      }

      readFlag.mockRejectedValue(new Error("Flags 503"));
      expect(await readConfig()).toMatchObject({ value: false });
      expect(await readEnabled()).toBe(false);

      readFlag.mockResolvedValue({ value: "invalid" });
      await expect(readConfig()).rejects.toThrow();
      expect(await readEnabled()).toBe(false);
    },
  );
});
