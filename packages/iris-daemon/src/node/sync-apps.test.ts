import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  buildObsidianOpenVaultUri,
  discoverObsidianVaults,
  ensureSyncApps,
  obsidianConfigPath,
  readSyncAppsStatus,
  type SyncAppsDeps,
} from "./sync-apps.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempHome(): Promise<{ homeDir: string; runDir: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "iris-sync-apps-"));
  tempDirs.push(root);
  const homeDir = path.join(root, "home");
  const runDir = path.join(root, "run");
  await mkdir(path.join(homeDir, "Documents", "Primary Vault"), {
    recursive: true,
  });
  await mkdir(path.join(homeDir, "Documents", "Work Vault"), {
    recursive: true,
  });
  const obsPath = obsidianConfigPath(homeDir);
  await mkdir(path.dirname(obsPath), { recursive: true });
  await writeFile(
    obsPath,
    JSON.stringify({
      vaults: {
        v1: { path: path.join(homeDir, "Documents", "Primary Vault") },
        v2: {
          path: path.join(homeDir, "Documents", "Work Vault"),
          open: true,
        },
        v3: {
          path: path.join(homeDir, "Documents", "Deleted Vault"),
          open: true,
        },
      },
    }),
    "utf8",
  );
  return { homeDir, runDir };
}

async function writeBothVaultsOpen(homeDir: string): Promise<void> {
  await writeFile(
    obsidianConfigPath(homeDir),
    JSON.stringify({
      vaults: {
        v1: {
          path: path.join(homeDir, "Documents", "Primary Vault"),
          open: true,
        },
        v2: {
          path: path.join(homeDir, "Documents", "Work Vault"),
          open: true,
        },
      },
    }),
    "utf8",
  );
}

async function checkPathExists(target: string): Promise<boolean> {
  const { access } = await import("node:fs/promises");
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

describe("sync-apps keepalive", () => {
  test("discoverObsidianVaults filters missing directories and sorts by name", async () => {
    const { homeDir } = await makeTempHome();
    const vaults = await discoverObsidianVaults(homeDir);
    expect(
      vaults.map((v) => ({ id: v.id, name: v.name, open: v.open })),
    ).toEqual([
      { id: "v1", name: "Primary Vault", open: false },
      { id: "v2", name: "Work Vault", open: true },
    ]);
    expect(buildObsidianOpenVaultUri("Primary Vault")).toBe(
      "obsidian://open?vault=Primary%20Vault",
    );
  });

  test("ensureSyncApps launches missing Apple apps and reopens Obsidian vaults when renderers are missing", async () => {
    const { homeDir, runDir } = await makeTempHome();
    const running = new Set<string>(["Mail", "Messages", "Obsidian"]);
    let renderers = 0;
    const openedApps: { name: string; hidden: boolean }[] = [];
    const openedUris: string[] = [];

    const deps: SyncAppsDeps = {
      homeDir,
      runDir,
      platform: "darwin",
      now: () => "2026-12-28T03:00:00.000Z",
      sleep: async () => {
        await Promise.resolve();
      },
      isProcessRunning: async (name) => {
        await Promise.resolve();
        return running.has(name);
      },
      countObsidianRenderers: async () => {
        await Promise.resolve();
        return renderers;
      },
      openApp: async (name, hidden) => {
        await Promise.resolve();
        openedApps.push({ name, hidden });
        running.add(name);
      },
      openUri: async (uri) => {
        openedUris.push(uri);
        renderers += 1;
        await writeBothVaultsOpen(homeDir);
      },
      pathExists: checkPathExists,
    };

    const status = await ensureSyncApps(deps);
    expect(status.error).toBeNull();
    expect(openedApps).toEqual([
      { name: "Calendar", hidden: true },
      { name: "Contacts", hidden: true },
    ]);
    expect(openedUris).toEqual([
      "obsidian://open?vault=Primary%20Vault",
      "obsidian://open?vault=Work%20Vault",
    ]);
    expect(status.obsidian.rendererCount).toBe(2);
    expect(status.obsidian.vaults.every((v) => v.open)).toBe(true);
    expect(status.actions).toEqual([
      "launched:Calendar",
      "launched:Contacts",
      "opened-vault:Primary Vault",
      "opened-vault:Work Vault",
    ]);

    const persisted = await readSyncAppsStatus({ runDir });
    expect(persisted).toEqual(status);
  });

  test("ensureSyncApps is a silent no-op when all apps and vault renderers are already active", async () => {
    const { homeDir, runDir } = await makeTempHome();
    await writeBothVaultsOpen(homeDir);

    const actionsTaken: string[] = [];
    const deps: SyncAppsDeps = {
      homeDir,
      runDir,
      platform: "darwin",
      now: () => "2026-12-28T03:05:00.000Z",
      sleep: async () => {
        await Promise.resolve();
      },
      isProcessRunning: async () => {
        await Promise.resolve();
        return true;
      },
      countObsidianRenderers: async () => {
        await Promise.resolve();
        return 2;
      },
      openApp: async (name) => {
        await Promise.resolve();
        actionsTaken.push(name);
      },
      openUri: async (uri) => {
        await Promise.resolve();
        actionsTaken.push(uri);
      },
      pathExists: checkPathExists,
    };

    const status = await ensureSyncApps(deps);
    expect(status.actions).toEqual([]);
    expect(actionsTaken).toEqual([]);
    expect(status.obsidian.rendererCount).toBe(2);
  });
});
