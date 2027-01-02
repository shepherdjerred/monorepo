import { beforeEach, expect, test, vi } from "vitest";
import type {
  FlagConfigSource,
  FlagSourceOptions,
} from "@shepherdjerred/feature-flags/config-source.ts";
import { sourceCacheConfig } from "#src/checkout/config.ts";
import { maintenanceConfig } from "#src/maintenance-config.ts";
import { extendedVerifyConfig } from "#src/extended-config.ts";
import { deliveryPublicationEnabled } from "#src/delivery-config.ts";
import {
  performanceConfig,
  DISABLED_PERFORMANCE,
} from "#src/performance-config.ts";

const flag = vi.fn<FlagConfigSource["get"]>();
const factory = vi.fn((_options: FlagSourceOptions) => ({
  name: "flag" as const,
  get: flag,
}));
beforeEach(() => {
  vi.clearAllMocks();
  flag.mockReset();
});

test("Delivery publication requires a fresh explicit boolean authorization", async () => {
  flag.mockResolvedValue(undefined);
  expect(await deliveryPublicationEnabled("main", factory)).toBe(false);
  flag.mockResolvedValue({ value: true });
  expect(await deliveryPublicationEnabled("main", factory)).toBe(true);
  expect(factory).toHaveBeenLastCalledWith(
    expect.objectContaining({ requireFreshSnapshot: true }),
  );
  flag.mockResolvedValue({ value: false });
  expect(await deliveryPublicationEnabled("main", factory)).toBe(false);
  flag.mockResolvedValue({ value: "true" });
  await expect(deliveryPublicationEnabled("main", factory)).rejects.toThrow();
  flag.mockRejectedValue(new Error("Unavailable"));
  expect(await deliveryPublicationEnabled("main", factory)).toBe(false);
});

test("performance flags preserve explicit false, reject invalid values and use declared defaults on absence or outage", async () => {
  const defaults = {
    ...DISABLED_PERFORMANCE,
    gradle: true,
    copyfile: true,
    scratch: true,
    miseInstalls: true,
    ramWorkspace: true,
  };
  flag.mockResolvedValue(undefined);
  expect(await performanceConfig("main", factory)).toEqual(defaults);
  flag.mockResolvedValue({ value: false });
  expect(await performanceConfig("ci-canary/performance", factory)).toEqual(
    DISABLED_PERFORMANCE,
  );
  expect(factory).toHaveBeenLastCalledWith(
    expect.objectContaining({
      targetingKey: "ci-canary/performance",
      attributes: { stage: "beta" },
      requireFreshSnapshot: true,
    }),
  );
  flag.mockResolvedValue({ value: true });
  expect(
    Object.values(await performanceConfig("ci-canary/performance", factory)),
  ).toEqual([true, true, true, true, true, true, true, true]);
  expect(
    flag.mock.calls
      .map((call) => call[0])
      .filter(
        (request) => request.flag === "woodpecker-mise-shared-installs-enabled",
      ),
  ).not.toEqual([]);
  flag.mockResolvedValue({ value: "true" });
  await expect(performanceConfig("main", factory)).rejects.toThrow();
  flag.mockRejectedValue(new Error("unavailable"));
  expect(await performanceConfig("main", factory)).toEqual(defaults);
});

const ramWorkspace = async (branch = "main") => {
  const options = await performanceConfig(branch, factory);
  return options.ramWorkspace;
};

test("the RAM workspace route reads its own flag, defaults to its production declaration, honours true and false and rejects invalid values", async () => {
  const requested = () =>
    flag.mock.calls
      .map((call) => call[0])
      .filter((request) => request.flag === "woodpecker-ram-workspace-enabled");
  // Absent: the declared production default.
  flag.mockResolvedValue(undefined);
  expect(await ramWorkspace()).toBe(true);
  expect(requested()).toHaveLength(1);
  // Explicit false stops the chain; only this flag is turned off.
  flag.mockImplementation((request) =>
    Promise.resolve(
      request.flag === "woodpecker-ram-workspace-enabled"
        ? { value: false }
        : undefined,
    ),
  );
  expect(await performanceConfig("main", factory)).toEqual({
    ...DISABLED_PERFORMANCE,
    gradle: true,
    copyfile: true,
    scratch: true,
    miseInstalls: true,
    ramWorkspace: false,
  });
  flag.mockResolvedValue({ value: true });
  expect(await ramWorkspace("ci-canary/ram-workspace")).toBe(true);
  // A present invalid value fails instead of guessing.
  flag.mockImplementation((request) =>
    Promise.resolve(
      request.flag === "woodpecker-ram-workspace-enabled"
        ? { value: "true" }
        : undefined,
    ),
  );
  await expect(ramWorkspace()).rejects.toThrow();
  // An unavailable source falls through to the declared default.
  flag.mockRejectedValue(new Error("Flag service unavailable"));
  expect(await ramWorkspace()).toBe(true);
});

test("the extended verification lane defaults on in production, reads its flag and keeps that default on outage", async () => {
  flag.mockResolvedValue(undefined);
  expect(await extendedVerifyConfig(factory)).toMatchObject({
    value: true,
    source: "default",
  });
  expect(factory).toHaveBeenCalledWith({
    targetingKey: "woodpecker-extended-verify",
    attributes: { stage: "prod" },
    kinds: { enabled: "boolean" },
    requireFreshSnapshot: true,
  });
  expect(flag.mock.calls[0]?.[0]).toMatchObject({
    flag: "woodpecker-extended-verify-enabled",
  });
  flag.mockResolvedValue({ value: false });
  expect(await extendedVerifyConfig(factory)).toMatchObject({
    value: false,
    source: "flag",
  });
  flag.mockResolvedValue({ value: true });
  expect(await extendedVerifyConfig(factory)).toMatchObject({
    value: true,
    source: "flag",
  });
  flag.mockResolvedValue({ value: "true" });
  await expect(extendedVerifyConfig(factory)).rejects.toThrow();
  flag.mockRejectedValue(new Error("Flag service unavailable"));
  expect(await extendedVerifyConfig(factory)).toMatchObject({
    value: true,
    source: "default",
  });
});

test.each(["main", "feature/example", "ci-canary/cache"])(
  "cache targeting uses the signed branch %s and a fresh snapshot",
  async (branch) => {
    flag.mockResolvedValue(undefined);
    await sourceCacheConfig(branch, factory);
    expect(factory).toHaveBeenCalledWith({
      targetingKey: branch,
      attributes: { stage: branch.startsWith("ci-canary/") ? "beta" : "prod" },
      kinds: { enabled: "boolean" },
      requireFreshSnapshot: true,
    });
    expect(flag.mock.calls[0]?.[0]).toMatchObject({
      flag: "woodpecker-source-cache-enabled",
    });
  },
);

test.each([false, true])(
  "maintenance canaries are separate from main activation (manual=%s)",
  async (manual) => {
    flag.mockResolvedValue(undefined);
    expect(await maintenanceConfig(manual, factory)).toMatchObject({
      value: false,
      source: "default",
    });
    expect(factory).toHaveBeenCalledWith({
      targetingKey: manual
        ? "woodpecker-maintenance-manual"
        : "woodpecker-maintenance-prod",
      attributes: { stage: manual ? "beta" : "prod" },
      kinds: { enabled: "boolean" },
      requireFreshSnapshot: true,
    });
    expect(flag.mock.calls[0]?.[0]).toMatchObject({
      flag: "woodpecker-maintenance-lanes-enabled",
    });
    flag.mockResolvedValue({ value: false });
    expect(await maintenanceConfig(manual, factory)).toMatchObject({
      value: false,
      source: "flag",
    });
    flag.mockResolvedValue({ value: true });
    expect(await maintenanceConfig(manual, factory)).toMatchObject({
      value: true,
      source: "flag",
    });
    flag.mockResolvedValue({ value: "true" });
    await expect(maintenanceConfig(manual, factory)).rejects.toThrow();
    flag.mockRejectedValue(new Error("Flag service unavailable"));
    expect(await maintenanceConfig(manual, factory)).toMatchObject({
      value: false,
      source: "default",
    });
  },
);

test("cache defaults off and records authoritative false provenance", async () => {
  flag.mockResolvedValue(undefined);
  expect(await sourceCacheConfig("main", factory)).toMatchObject({
    value: false,
    source: "default",
  });
  flag.mockResolvedValue({ value: false });
  expect(await sourceCacheConfig("main", factory)).toMatchObject({
    value: false,
    source: "flag",
  });
  flag.mockResolvedValue({ value: true });
  expect(await sourceCacheConfig("main", factory)).toMatchObject({
    value: true,
    source: "flag",
  });
});

test("invalid present values fail and unavailable flags leave ordinary checkout enabled", async () => {
  flag.mockResolvedValue({ value: "true" });
  await expect(sourceCacheConfig("main", factory)).rejects.toThrow();
  flag.mockRejectedValue(new Error("unavailable"));
  expect(await sourceCacheConfig("main", factory)).toMatchObject({
    value: false,
    source: "default",
  });
});
