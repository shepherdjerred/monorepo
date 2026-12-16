import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";

import { mapWithConcurrency, readTextIfExists } from "./index.ts";

describe("mapWithConcurrency", () => {
  test("never exceeds the concurrency limit and preserves order", async () => {
    const items = Array.from({ length: 40 }, (_, index) => index);
    let inFlight = 0;
    let peak = 0;

    const results = await mapWithConcurrency(items, 5, async (item, index) => {
      expect(index).toBe(item);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await Bun.sleep(index % 4 === 0 ? 10 : 2);
      inFlight -= 1;
      return item * 2;
    });

    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(5);
    expect(inFlight).toBe(0);
    expect(results).toEqual(items.map((item) => item * 2));
  });

  test("returns empty array for empty input without invoking callback", async () => {
    let calls = 0;
    const results = await mapWithConcurrency([], 4, () => {
      calls += 1;
      return Promise.resolve(1);
    });
    expect(results).toEqual([]);
    expect(calls).toBe(0);
  });

  test("preserves undefined results cleanly", async () => {
    const results = await mapWithConcurrency([1, 2, 3], 2, (item) =>
      Promise.resolve(item === 2 ? undefined : item),
    );
    expect(results).toEqual([1, undefined, 3]);
  });

  test("rejects invalid concurrency limits", async () => {
    await expect(
      mapWithConcurrency([1], 0, (x) => Promise.resolve(x)),
    ).rejects.toThrow(RangeError);
    await expect(
      mapWithConcurrency([1], -3, (x) => Promise.resolve(x)),
    ).rejects.toThrow(RangeError);
    await expect(
      mapWithConcurrency([1], 1.5, (x) => Promise.resolve(x)),
    ).rejects.toThrow(RangeError);
  });
});

describe("readTextIfExists", () => {
  test("reads existing files and returns undefined for missing files", async () => {
    const tempDir = await mkdtemp(
      path.join(os.tmpdir(), "concurrency-read-test-"),
    );
    try {
      const existingPath = path.join(tempDir, "present.txt");
      await Bun.write(existingPath, "hello\n");
      expect(await readTextIfExists(existingPath)).toBe("hello\n");
      expect(
        await readTextIfExists(path.join(tempDir, "missing.txt")),
      ).toBeUndefined();
      expect(await readTextIfExists(tempDir)).toBeUndefined();
      expect(
        await readTextIfExists(path.join(existingPath, "nested.txt")),
      ).toBeUndefined();
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
