import { beforeEach, describe, expect, test, vi } from "vitest";
import type { FlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { christmasTreeConfig } from "./christmas-tree.ts";

const flag = vi.fn<FlagConfigSource["get"]>();
const createSource = () => ({ name: "flag" as const, get: flag });

beforeEach(() => {
  vi.resetAllMocks();
  flag.mockResolvedValue(undefined);
});

describe("Christmas tree configuration", () => {
  test("defaults on when flag is absent and reports default provenance", async () => {
    expect(await christmasTreeConfig(createSource)).toEqual({
      enabled: true,
      source: "default",
      sourceAvailable: true,
    });
  });

  test("honors explicit false from Flags", async () => {
    flag.mockResolvedValue({ value: false });
    expect(await christmasTreeConfig(createSource)).toEqual({
      enabled: false,
      source: "flag",
      sourceAvailable: true,
    });
  });

  test("honors explicit true from Flags", async () => {
    flag.mockResolvedValue({ value: true });
    expect(await christmasTreeConfig(createSource)).toEqual({
      enabled: true,
      source: "flag",
      sourceAvailable: true,
    });
  });

  test("rejects invalid present flag values", async () => {
    flag.mockResolvedValue({ value: "not-a-boolean" });
    await expect(christmasTreeConfig(createSource)).rejects.toThrow();
  });

  test("falls back to default and marks source unavailable on source failure", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {
      /* Intentional source-outage observation without test diagnostics. */
    });
    try {
      flag.mockRejectedValue(new Error("flags outage"));
      expect(await christmasTreeConfig(createSource)).toEqual({
        enabled: true,
        source: "default",
        sourceAvailable: false,
      });
      expect(warning).toHaveBeenCalledOnce();
    } finally {
      warning.mockRestore();
    }
  });
});
