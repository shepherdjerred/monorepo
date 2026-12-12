import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { expect, test, vi } from "vitest";
import { stormSeasonalAnnouncementsEnabled } from "./storm-seasonal-announcements.ts";

vi.mock("@shepherdjerred/feature-flags/config-source.ts", () => ({
  createFlagConfigSource: vi.fn(),
}));
const source = vi.mocked(createFlagConfigSource);

test.each([
  [undefined, true],
  [{ value: true }, true],
  [{ value: false }, false],
])("uses the resolved rollout value %j", async (answer, enabled) => {
  source.mockReturnValueOnce({
    name: "flag",
    get: vi.fn().mockResolvedValue(answer),
  });
  await expect(stormSeasonalAnnouncementsEnabled()).resolves.toBe(enabled);
  expect(source).toHaveBeenLastCalledWith(
    expect.objectContaining({
      targetingKey: "the-storm-seasonal-calendar",
      requireFreshSnapshot: true,
    }),
  );
});

test("leaves seasonal publication disabled while freshness cannot be confirmed", async () => {
  source.mockImplementationOnce(({ onUnavailable }) => ({
    name: "flag",
    get: (names) => {
      onUnavailable?.(names.flag);
      return Promise.resolve(undefined);
    },
  }));
  await expect(stormSeasonalAnnouncementsEnabled()).resolves.toBe(false);
});

test("fails validation on a present invalid flag value", async () => {
  source.mockReturnValueOnce({
    name: "flag",
    get: vi.fn().mockResolvedValue({ value: "true" }),
  });
  await expect(stormSeasonalAnnouncementsEnabled()).rejects.toThrow();
});
