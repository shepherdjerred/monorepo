import { describe, expect, test, vi } from "vitest";
import type { FlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import {
  mergeTrainBrowserGateConfig,
  mergeTrainBrowserGateEnabled,
  mergeTrainFirstConfig,
  mergeTrainFirstEnabled,
  mergeTrainImageSmokeConfig,
  mergeTrainImageSmokeEnabled,
} from "#src/performance-config.ts";

const readFlag = vi.fn<FlagConfigSource["get"]>();
const createSource = () => ({ name: "flag" as const, get: readFlag });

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
        expect(await readConfig(createSource)).toMatchObject(expected);
        expect(await readEnabled(createSource)).toBe(expected.value);
      }

      readFlag.mockRejectedValue(new Error("Flags 503"));
      expect(await readConfig(createSource)).toMatchObject({ value: false });
      expect(await readEnabled(createSource)).toBe(false);

      readFlag.mockResolvedValue({ value: "invalid" });
      await expect(readConfig(createSource)).rejects.toThrow();
      expect(await readEnabled(createSource)).toBe(false);
    },
  );
});
