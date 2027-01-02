import { expect, test } from "vitest";
import { useFakeFlagSource } from "#config/flag-source.test-support.ts";
import { scheduleRerunsEnabled } from "./enabled.ts";

const source = useFakeFlagSource();

test("the flag decides, from a fresh snapshot", async () => {
  source.get.mockResolvedValue({ value: true });
  expect(await scheduleRerunsEnabled(source.create)).toBe(true);
  expect(source.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      targetingKey: "temporal-schedule-reruns-prod",
      requireFreshSnapshot: true,
    }),
  );
  source.get.mockResolvedValue({ value: false });
  expect(await scheduleRerunsEnabled(source.create)).toBe(false);
});

test("an absent or failing flag starts no reruns", async () => {
  expect(await scheduleRerunsEnabled(source.create)).toBe(false);
  source.get.mockRejectedValue(new Error("flags are down"));
  expect(await scheduleRerunsEnabled(source.create)).toBe(false);
});
