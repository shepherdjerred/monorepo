import { DEFAULT_MERGE_TRAIN_CONFIG } from "@shepherdjerred/ops-model/merge-train.ts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const flag = vi.hoisted(() => vi.fn());
vi.mock("@shepherdjerred/feature-flags/config-source.ts", () => ({
  createFlagConfigSource: () => ({ name: "flag", get: flag }),
}));
import {
  agentOwnerWakeupEnabled,
  mergeTrainConfig,
  hubGraphsEnabled,
  renovateGroupingEnabled,
} from "#infrastructure/digest-flag";

beforeEach(() => {
  vi.resetAllMocks();
  flag.mockResolvedValue(undefined);
});

describe("merge train flag configuration", () => {
  it("defaults disabled with standard batching settings on absence", async () => {
    expect(await mergeTrainConfig()).toEqual(DEFAULT_MERGE_TRAIN_CONFIG);
  });

  it("resolves live boolean and JSON variant settings from Flags", async () => {
    const answers: Record<string, unknown> = {
      mergeTrainEnabled: true,
      mergeTrainFlakeRetryEnabled: false,
      mergeTrainEjectEnabled: true,
      mergeTrainSettings: JSON.stringify({
        coalesceWindowSeconds: 45,
        maxBatchSize: 8,
        maxPrsPerTrain: 10,
        speculativeOverlap: false,
        trainFirst: true,
        maxParallelTrains: 2,
      }),
    };
    flag.mockImplementation(({ key }: { key: string }) =>
      Promise.resolve(key in answers ? { value: answers[key] } : undefined),
    );
    expect(await mergeTrainConfig()).toEqual({
      enabled: true,
      coalesceWindowSeconds: 45,
      maxBatchSize: 8,
      maxPrsPerTrain: 10,
      speculativeOverlap: false,
      trainFirst: true,
      maxParallelTrains: 2,
      flakeRetryEnabled: false,
      ejectEnabled: true,
    });
  });

  it("applies schema defaults for maxPrsPerTrain, trainFirst, flakeRetryEnabled, and ejectEnabled when omitted", async () => {
    const answers: Record<string, unknown> = {
      mergeTrainEnabled: true,
      mergeTrainSettings: JSON.stringify({
        coalesceWindowSeconds: 30,
        maxBatchSize: 4,
        speculativeOverlap: true,
      }),
    };
    flag.mockImplementation(({ key }: { key: string }) =>
      Promise.resolve(key in answers ? { value: answers[key] } : undefined),
    );
    expect(await mergeTrainConfig()).toEqual({
      enabled: true,
      coalesceWindowSeconds: 30,
      maxBatchSize: 4,
      maxPrsPerTrain: 15,
      speculativeOverlap: true,
      trainFirst: false,
      maxParallelTrains: 1,
      flakeRetryEnabled: true,
      ejectEnabled: true,
    });
  });

  it("preserves explicit false without falling through to defaults", async () => {
    flag.mockImplementation(({ key }: { key: string }) =>
      Promise.resolve(
        key === "mergeTrainEnabled" || key === "mergeTrainFlakeRetryEnabled"
          ? { value: false }
          : undefined,
      ),
    );
    expect(await mergeTrainConfig()).toEqual({
      ...DEFAULT_MERGE_TRAIN_CONFIG,
      enabled: false,
      flakeRetryEnabled: false,
    });
  });

  it("rejects malformed merge-train-settings payloads", async () => {
    flag.mockImplementation(({ key }: { key: string }) =>
      Promise.resolve(
        key === "mergeTrainSettings"
          ? { value: JSON.stringify({ maxBatchSize: 99 }) }
          : { value: true },
      ),
    );
    await expect(mergeTrainConfig()).rejects.toThrow();
  });

  it("observes flag source outages and falls back to safe disabled defaults", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {
      // Assert warning observation without noisy test stderr.
    });
    flag.mockRejectedValue(new Error("flags offline"));
    try {
      expect(await mergeTrainConfig()).toEqual(DEFAULT_MERGE_TRAIN_CONFIG);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

describe.each([
  { key: "agentOwnerWakeupEnabled", read: agentOwnerWakeupEnabled },
  { key: "hubGraphsEnabled", read: hubGraphsEnabled },
  { key: "renovateGroupingEnabled", read: renovateGroupingEnabled },
])("$key flag configuration", ({ key: name, read }) => {
  it("defaults enabled via managed inventory on absence", async () => {
    expect(await read()).toBe(true);
  });

  it("preserves explicit false without falling through to default", async () => {
    flag.mockImplementation(({ key }: { key: string }) =>
      Promise.resolve(key === name ? { value: false } : undefined),
    );
    expect(await read()).toBe(false);
  });

  it("rejects invalid non-boolean flag values", async () => {
    flag.mockResolvedValue({ value: "false" });
    await expect(read()).rejects.toThrow();
  });

  it("observes flag source outages and falls back to managed default", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {
      // Assert warning observation without noisy test stderr.
    });
    flag.mockRejectedValue(new Error("flags offline"));
    try {
      expect(await read()).toBe(true);
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
