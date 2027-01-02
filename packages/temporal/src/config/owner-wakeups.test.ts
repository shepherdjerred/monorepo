import { describe, expect, it, vi } from "vitest";
import { useFakeFlagSource } from "./flag-source.test-support.ts";
import {
  temporalOwnerWakeupConfig,
  temporalOwnerWakeupEnabled,
} from "./owner-wakeups.ts";

const flagSource = useFakeFlagSource("prod");

describe("temporal owner wakeup flag configuration", () => {
  it("defaults enabled from managed prod inventory on absence", async () => {
    expect(await temporalOwnerWakeupConfig(flagSource.create)).toMatchObject({
      value: true,
      source: "default",
    });
    expect(await temporalOwnerWakeupEnabled(flagSource.create)).toBe(true);
    expect(flagSource.create).toHaveBeenCalledWith({
      targetingKey: "temporal-owner-wakeups",
      attributes: { stage: "prod" },
      kinds: { enabled: "boolean" },
    });
  });

  it.each([false, true])(
    "resolves explicit %s from Flags without falling through",
    async (value) => {
      flagSource.get.mockResolvedValue({ value });
      expect(await temporalOwnerWakeupConfig(flagSource.create)).toMatchObject({
        value,
        source: "flag",
      });
      expect(await temporalOwnerWakeupEnabled(flagSource.create)).toBe(value);
    },
  );

  it.each([0, 1, "true", "false", null])(
    "rejects invalid present flag value %s",
    async (value) => {
      flagSource.get.mockResolvedValue({ value });
      await expect(
        temporalOwnerWakeupConfig(flagSource.create),
      ).rejects.toThrow();
    },
  );

  it("falls back to managed default on source failure and observes warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {
      // Assert warning observation without noisy test stderr.
    });
    flagSource.get.mockRejectedValue(new Error("provider unavailable"));
    try {
      expect(await temporalOwnerWakeupConfig(flagSource.create)).toMatchObject({
        value: true,
        source: "default",
      });
      expect(warn).toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
