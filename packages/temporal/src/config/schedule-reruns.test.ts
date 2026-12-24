import { expect, test, vi } from "vitest";
import { useMockedFlagSource } from "./flag-source.test-support.ts";

vi.mock("@shepherdjerred/feature-flags/config-source.ts", () => ({
  createFlagConfigSource: vi.fn(),
}));
import { scheduleRerunsEnabled } from "./schedule-reruns.ts";

const source = useMockedFlagSource();

test("the flag decides, from a fresh snapshot", async () => {
  source.get.mockResolvedValue({ value: true });
  expect(await scheduleRerunsEnabled()).toBe(true);
  expect(source.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      targetingKey: "temporal-schedule-reruns-prod",
      requireFreshSnapshot: true,
    }),
  );
  source.get.mockResolvedValue({ value: false });
  expect(await scheduleRerunsEnabled()).toBe(false);
});

test("an absent or failing flag starts no reruns", async () => {
  expect(await scheduleRerunsEnabled()).toBe(false);
  source.get.mockRejectedValue(new Error("flags are down"));
  expect(await scheduleRerunsEnabled()).toBe(false);
});
