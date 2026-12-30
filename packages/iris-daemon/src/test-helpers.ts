import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach } from "vitest";
import {
  ensureIrisDirectories,
  loadDaemonConfig,
  type IrisDaemonConfig,
} from "#src/config/paths.ts";
import { FileSqliteSessionStore } from "#src/store/session-store.ts";

export function useTempDirFactory(
  defaultPrefix = "iris-test-",
): (prefix?: string) => Promise<string> {
  const dirs: string[] = [];
  afterEach(async () => {
    const toRemove = dirs.splice(0);
    await Promise.all(
      toRemove.map((dir) => rm(dir, { recursive: true, force: true })),
    );
  });
  return async (prefix = defaultPrefix): Promise<string> => {
    const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
    dirs.push(dir);
    return dir;
  };
}

export async function createFixtureStore(irisHome: string): Promise<{
  readonly config: IrisDaemonConfig;
  readonly store: FileSqliteSessionStore;
  readonly sessionDir: string;
}> {
  const config = await loadDaemonConfig({ irisHome, fixtureMode: true });
  await ensureIrisDirectories(config);
  const store = new FileSqliteSessionStore(config);
  await store.initialize();
  return { config, store, sessionDir: store.getSessionDir("home") };
}
