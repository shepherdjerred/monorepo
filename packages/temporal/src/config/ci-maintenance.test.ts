import { expect, test, vi } from "vitest";
import { useFakeFlagSource } from "./flag-source.test-support.ts";
import {
  ciMaintenanceDispatchState,
  ciMaintenanceEnabled,
  ciWorkspaceGoldenRamEnabled,
  ciWorkspaceGoldenRefreshState,
  ciWorkspaceSeedRefreshEnabled,
} from "./ci-maintenance.ts";

const source = useFakeFlagSource();

test.each([
  [false, "ci-workspace-seed-refresh-enabled", ciWorkspaceSeedRefreshEnabled],
  [true, "ci-workspace-seed-refresh-enabled", ciWorkspaceSeedRefreshEnabled],
  // The RAM golden seed: Temporal's side of woodpecker-ram-workspace-enabled.
  [false, "ci-workspace-golden-ram-enabled", ciWorkspaceGoldenRamEnabled],
  [true, "ci-workspace-golden-ram-enabled", ciWorkspaceGoldenRamEnabled],
] as const)(
  "the deployed production worker honors %s for %s",
  async (enabled, flag, read) => {
    source.get.mockResolvedValue({ value: enabled });
    expect(await read(source.create)).toBe(enabled);
    expect(source.create).toHaveBeenCalledExactlyOnceWith({
      targetingKey: "ci-maintenance-prod",
      attributes: { environment: "prod", stage: "prod" },
      kinds: { enabled: "boolean" },
      requireFreshSnapshot: true,
    });
    expect(source.get.mock.calls[0]?.[0].flag).toBe(flag);
  },
);

test("absent and unavailable seed flags keep production dispatch disabled", async () => {
  expect(await ciWorkspaceSeedRefreshEnabled(source.create)).toBe(false);
  source.get.mockRejectedValue(new Error("source unavailable"));
  expect(await ciWorkspaceSeedRefreshEnabled(source.create)).toBe(false);
});

test("a beta namespace cannot activate the production seed producer", async () => {
  vi.stubEnv("TEMPORAL_NAMESPACE", "beta");
  source.get.mockImplementation(() =>
    Promise.resolve({
      value: source.create.mock.calls[0]?.[0].attributes?.["stage"] === "beta",
    }),
  );
  expect(await ciWorkspaceSeedRefreshEnabled(source.create)).toBe(false);
});

test.each([0, "true", null])(
  "invalid seed flag %s fails visibly",
  async (value) => {
    source.get.mockResolvedValue({ value });
    await expect(
      ciWorkspaceSeedRefreshEnabled(source.create),
    ).rejects.toThrow();
  },
);

test.each([
  [true, "on"],
  [false, "off"],
])("an answered golden flag %s reads %s for monitors", async (value, state) => {
  source.get.mockResolvedValue({ value });
  expect(await ciWorkspaceGoldenRefreshState(source.create)).toBe(state);
  expect(source.get.mock.calls[0]?.[0].flag).toBe(
    "ci-workspace-golden-refresh-enabled",
  );
});

test("an absent flag is off, but an unavailable source is unknown, not off", async () => {
  expect(await ciMaintenanceDispatchState(source.create)).toBe("off");
  source.get.mockRejectedValue(new Error("source unavailable"));
  expect(await ciMaintenanceDispatchState(source.create)).toBe("unknown");
  // Dispatch itself still fails closed.
  expect(await ciMaintenanceEnabled(source.create)).toBe(false);
});

test("an absent or unavailable RAM golden flag seeds nothing, and an invalid one fails", async () => {
  expect(await ciWorkspaceGoldenRamEnabled(source.create)).toBe(false);
  source.get.mockRejectedValue(new Error("source unavailable"));
  expect(await ciWorkspaceGoldenRamEnabled(source.create)).toBe(false);
  source.get.mockResolvedValue({ value: "true" });
  await expect(ciWorkspaceGoldenRamEnabled(source.create)).rejects.toThrow();
});
