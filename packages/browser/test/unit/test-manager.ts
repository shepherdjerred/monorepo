import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BrowserManager } from "#core/manager.ts";

export async function withTestManager(
  prefix: string,
  run: (manager: BrowserManager) => Promise<void>,
): Promise<void> {
  const tmp = await mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    const manager = new BrowserManager({
      host: "cluster-browser",
      hostKind: "cluster",
      profilesDir: path.join(tmp, "profiles"),
      extensionsDir: path.join(tmp, "extensions"),
      browsersDir: path.join(tmp, "browsers"),
      recordingsDir: path.join(tmp, "recordings"),
      reportsDir: path.join(tmp, "reports"),
    });
    await manager.init();
    await run(manager);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}
