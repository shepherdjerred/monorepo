import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { resolvePrebuiltScoutWorkflowBundlePath } from "#src/temporal/workflow-bundle.ts";

describe("resolvePrebuiltScoutWorkflowBundlePath", () => {
  test("returns the bundle path when workflows-bundle.js exists", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "scout-bundle-"));
    try {
      const bundlePath = path.join(dir, "workflows-bundle.js");
      await Bun.write(bundlePath, "// scout bundle");
      expect(await resolvePrebuiltScoutWorkflowBundlePath(dir)).toBe(
        bundlePath,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("returns undefined when workflows-bundle.js is absent", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "scout-no-bundle-"));
    try {
      expect(await resolvePrebuiltScoutWorkflowBundlePath(dir)).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
