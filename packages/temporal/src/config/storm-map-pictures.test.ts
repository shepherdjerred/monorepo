import type { FlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { expect, test } from "vitest";
import { stormMapPicturesEnabled } from "./storm-map-pictures.ts";

const answering = async (get: FlagConfigSource["get"]) =>
  await stormMapPicturesEnabled(() => ({ name: "flag", get }));

test("the map job is on by default, and an explicit value wins", async () => {
  expect(
    await answering(async () => {
      await Promise.resolve();
    }),
  ).toBe(true);
  expect(await answering(async () => ({ value: false }))).toBe(false);
  expect(await answering(async () => ({ value: true }))).toBe(true);
});

test("an invalid value fails instead of using the default", async () => {
  await expect(answering(async () => ({ value: "true" }))).rejects.toThrow();
});

test("the map job stays off when Flags cannot answer", async () => {
  const stale = await stormMapPicturesEnabled((options) => ({
    name: "flag",
    get: async (names) => {
      options.onUnavailable?.(names.flag);
      return { value: true };
    },
  }));
  expect(stale).toBe(false);
  const failed = await answering(() =>
    Promise.reject(new Error("source unavailable")),
  );
  expect(failed).toBe(false);
});
