import { expect, test, vi } from "vitest";
import { useMockedFlagSource } from "./flag-source.test-support.ts";

vi.mock("@shepherdjerred/feature-flags/config-source.ts", () => ({
  createFlagConfigSource: vi.fn(),
}));
import {
  ciMaintenanceDispatchState,
  ciMaintenanceEnabled,
  ciWorkspaceGoldenRamEnabled,
  ciWorkspaceGoldenRefreshState,
  ciWorkspaceSeedRefreshEnabled,
} from "./ci-maintenance.ts";

const source = useMockedFlagSource();

test.each([false, true])(
  "the deployed production worker honors seed refresh %s",
  async (enabled) => {
    source.get.mockResolvedValue({ value: enabled });
    expect(await ciWorkspaceSeedRefreshEnabled()).toBe(enabled);
    expect(source.create).toHaveBeenCalledExactlyOnceWith({
      targetingKey: "ci-maintenance-prod",
      attributes: { environment: "prod", stage: "prod" },
      kinds: { enabled: "boolean" },
      requireFreshSnapshot: true,
    });
    expect(source.get.mock.calls[0]?.[0].flag).toBe(
      "ci-workspace-seed-refresh-enabled",
    );
  },
);

test("absent and unavailable seed flags keep production dispatch disabled", async () => {
  expect(await ciWorkspaceSeedRefreshEnabled()).toBe(false);
  source.get.mockRejectedValue(new Error("source unavailable"));
  expect(await ciWorkspaceSeedRefreshEnabled()).toBe(false);
});

test("a beta namespace cannot activate the production seed producer", async () => {
  vi.stubEnv("TEMPORAL_NAMESPACE", "beta");
  source.get.mockImplementation(() =>
    Promise.resolve({
      value: source.create.mock.calls[0]?.[0].attributes?.["stage"] === "beta",
    }),
  );
  expect(await ciWorkspaceSeedRefreshEnabled()).toBe(false);
});

test.each([0, "true", null])(
  "invalid seed flag %s fails visibly",
  async (value) => {
    source.get.mockResolvedValue({ value });
    await expect(ciWorkspaceSeedRefreshEnabled()).rejects.toThrow();
  },
);

test.each([
  [true, "on"],
  [false, "off"],
])("an answered golden flag %s reads %s for monitors", async (value, state) => {
  source.get.mockResolvedValue({ value });
  expect(await ciWorkspaceGoldenRefreshState()).toBe(state);
  expect(source.get.mock.calls[0]?.[0].flag).toBe(
    "ci-workspace-golden-refresh-enabled",
  );
});

test("an absent flag is off, but an unavailable source is unknown, not off", async () => {
  expect(await ciMaintenanceDispatchState()).toBe("off");
  source.get.mockRejectedValue(new Error("source unavailable"));
  expect(await ciMaintenanceDispatchState()).toBe("unknown");
  // Dispatch itself still fails closed.
  expect(await ciMaintenanceEnabled()).toBe(false);
});

test.each([false, true])(
  "the deployed production worker seeds the RAM golden only when its flag is %s",
  async (enabled) => {
    source.get.mockResolvedValue({ value: enabled });
    expect(await ciWorkspaceGoldenRamEnabled()).toBe(enabled);
    expect(source.create).toHaveBeenCalledExactlyOnceWith({
      targetingKey: "ci-maintenance-prod",
      attributes: { environment: "prod", stage: "prod" },
      kinds: { enabled: "boolean" },
      requireFreshSnapshot: true,
    });
    expect(source.get.mock.calls[0]?.[0].flag).toBe(
      "ci-workspace-golden-ram-enabled",
    );
  },
);

test("an absent or unavailable RAM golden flag seeds nothing, and an invalid one fails", async () => {
  expect(await ciWorkspaceGoldenRamEnabled()).toBe(false);
  source.get.mockRejectedValue(new Error("source unavailable"));
  expect(await ciWorkspaceGoldenRamEnabled()).toBe(false);
  source.get.mockResolvedValue({ value: "true" });
  await expect(ciWorkspaceGoldenRamEnabled()).rejects.toThrow();
});
