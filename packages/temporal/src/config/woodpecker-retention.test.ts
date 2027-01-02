import { describe, expect, test } from "vitest";
import { useFakeFlagSource } from "./flag-source.test-support.ts";
import { woodpeckerRetentionConfig } from "./woodpecker-retention.ts";

const source = useFakeFlagSource();

describe("Woodpecker log retention configuration", () => {
  test("absent flags default destructive cleanup off and retain thirty days", async () => {
    expect(await woodpeckerRetentionConfig(source.create)).toEqual({
      enabled: false,
      days: 30,
      provenance: { enabled: "default", days: "default" },
    });
    expect(source.create).toHaveBeenCalledExactlyOnceWith({
      targetingKey: "woodpecker-log-retention-prod",
      attributes: { environment: "prod" },
      kinds: { enabled: "boolean", days: "number" },
      requireFreshSnapshot: true,
      onUnavailable: expect.any(Function),
    });
    expect(
      source.get.mock.calls.map(([names]) => names.flag).toSorted(),
    ).toEqual([
      "woodpecker-log-retention-days",
      "woodpecker-log-retention-enabled",
    ]);
  });

  test("explicit false is authoritative rather than falling through to default", async () => {
    source.get.mockImplementation((names) =>
      Promise.resolve(names.key === "enabled" ? { value: false } : undefined),
    );
    expect(await woodpeckerRetentionConfig(source.create)).toEqual({
      enabled: false,
      days: 30,
      provenance: { enabled: "flag", days: "default" },
    });
  });

  test.each([30, 90, 3650])(
    "authoritative true enables cleanup with a validated %i day horizon",
    async (days) => {
      source.get.mockImplementation((names) =>
        Promise.resolve({ value: names.key === "enabled" || days }),
      );
      expect(await woodpeckerRetentionConfig(source.create)).toEqual({
        enabled: true,
        days,
        provenance: { enabled: "flag", days: "flag" },
      });
    },
  );

  // The registry's number schema also takes a decimal string (the env-layer
  // form), so "30" is valid; the flag layer's number kind never yields one.
  test.each([
    0,
    29,
    30.5,
    3651,
    "29",
    "3e1x",
    null,
    true,
    Number.NaN,
    Infinity,
  ])(
    "rejects a present invalid retention horizon %s without defaulting",
    async (days) => {
      source.get.mockImplementation((names) =>
        Promise.resolve({ value: names.key === "enabled" || days }),
      );
      await expect(woodpeckerRetentionConfig(source.create)).rejects.toThrow();
    },
  );

  test.each([0, 1, "false", "true", null])(
    "rejects a present invalid enabled value %s without defaulting",
    async (enabled) => {
      source.get.mockImplementation((names) =>
        Promise.resolve({ value: names.key === "enabled" ? enabled : 30 }),
      );
      await expect(woodpeckerRetentionConfig(source.create)).rejects.toThrow();
    },
  );

  test("a days-source exception disables cleanup even when enabled resolves true", async () => {
    source.get.mockImplementation((names) =>
      names.key === "enabled"
        ? Promise.resolve({ value: true })
        : Promise.reject(new Error("source unavailable")),
    );
    expect(await woodpeckerRetentionConfig(source.create)).toEqual({
      enabled: false,
      days: 30,
      provenance: { enabled: "flag", days: "default" },
    });
  });

  test("provider unavailability disables cleanup despite another authoritative true flag", async () => {
    source.get.mockImplementation((names) => {
      if (names.key === "enabled") return Promise.resolve({ value: true });
      const options = source.create.mock.calls[0]?.[0];
      if (options?.onUnavailable === undefined)
        throw new Error("Retention must observe unavailable flag evaluations");
      options.onUnavailable(names.flag);
      return Promise.resolve(undefined);
    });
    expect(await woodpeckerRetentionConfig(source.create)).toEqual({
      enabled: false,
      days: 30,
      provenance: { enabled: "flag", days: "default" },
    });
  });

  test("a recovered source can enable a later call without carrying outage state", async () => {
    source.get.mockRejectedValue(new Error("source unavailable"));
    expect(await woodpeckerRetentionConfig(source.create)).toEqual({
      enabled: false,
      days: 30,
      provenance: { enabled: "default", days: "default" },
    });
    source.get.mockImplementation((names) =>
      Promise.resolve({ value: names.key === "enabled" || 90 }),
    );
    expect(await woodpeckerRetentionConfig(source.create)).toEqual({
      enabled: true,
      days: 90,
      provenance: { enabled: "flag", days: "flag" },
    });
  });

  test("fatal provider-contract failures remain errors", async () => {
    const error = new Error("managed flag contract invalid");
    error.name = "ConfigSourceFatalError";
    source.get.mockRejectedValue(error);
    await expect(woodpeckerRetentionConfig(source.create)).rejects.toThrow(
      error,
    );
  });
});
