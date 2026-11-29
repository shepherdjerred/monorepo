import { expect, test } from "vitest";
import { requireFrozenRegistry } from "./image-refresh-services.ts";
import { StaleImageRefreshSource } from "./image-refresh-verifier.ts";

test("rejects a publication catalog change and preserves provider failures", async () => {
  await expect(
    requireFrozenRegistry(() => Promise.resolve("v1"), false),
  ).resolves.toBeUndefined();
  await expect(
    requireFrozenRegistry(() => Promise.resolve("v2"), true),
  ).resolves.toBeUndefined();
  await expect(
    requireFrozenRegistry(() => Promise.resolve("v1"), true),
  ).rejects.toBeInstanceOf(StaleImageRefreshSource);
  await expect(
    requireFrozenRegistry(() => Promise.resolve("v2"), false),
  ).rejects.toBeInstanceOf(StaleImageRefreshSource);
  const failure = new Error("Flags unavailable");
  await expect(
    requireFrozenRegistry(() => Promise.reject(failure), true),
  ).rejects.toBe(failure);
});
