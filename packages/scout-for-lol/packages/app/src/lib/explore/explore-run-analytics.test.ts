import { describe, expect, test } from "vitest";
import { claimExploreRunFinished } from "#src/lib/explore/explore-run-analytics.ts";
import { MemoryStorage } from "#src/lib/testing/memory-storage.ts";

describe("Explore completion analytics", () => {
  test("claims a run only once in shared storage", async () => {
    const storage = new MemoryStorage();

    await expect(claimExploreRunFinished("run-1", storage)).resolves.toBe(true);
    await expect(claimExploreRunFinished("run-1", storage)).resolves.toBe(
      false,
    );
  });

  test("retains only the newest completion claims", async () => {
    const storage = new MemoryStorage();
    for (let index = 0; index < 101; index += 1) {
      await claimExploreRunFinished(`run-${index.toString()}`, storage);
    }

    await expect(claimExploreRunFinished("run-0", storage)).resolves.toBe(true);
    await expect(claimExploreRunFinished("run-100", storage)).resolves.toBe(
      false,
    );
  });
});
