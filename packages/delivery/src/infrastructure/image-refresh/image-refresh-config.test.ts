import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { approvedImageRefreshRunner } from "./image-refresh-config.ts";

test("runner trust file is absent by default and rejects unpinned values", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "image-refresh-config-"));
  const runnerPath = path.join(directory, "runner-image");
  try {
    expect(await approvedImageRefreshRunner(runnerPath)).toBeUndefined();
    await writeFile(runnerPath, "docker.io/shepherdjerred/ci-base:latest");
    await expect(approvedImageRefreshRunner(runnerPath)).rejects.toThrow(
      "invalid",
    );
    const image = `docker.io/shepherdjerred/ci-base@sha256:${"a".repeat(64)}`;
    await writeFile(runnerPath, image);
    expect(await approvedImageRefreshRunner(runnerPath)).toBe(image);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
