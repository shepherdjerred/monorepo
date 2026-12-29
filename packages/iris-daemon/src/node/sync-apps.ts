import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import { spawnAndCapture } from "#src/node/spawn-capture.ts";

export const APPLE_SYNC_APPS = [
  "Mail",
  "Messages",
  "Calendar",
  "Contacts",
] as const;

const ObsidianVaultEntrySchema = z
  .object({
    path: z.string().min(1),
    open: z.boolean().optional(),
    ts: z.number().optional(),
  })
  .loose();

const ObsidianConfigSchema = z
  .object({
    vaults: z.record(z.string(), ObsidianVaultEntrySchema).default({}),
  })
  .loose();

export const SyncAppStateSchema = z.object({
  name: z.string(),
  running: z.boolean(),
  relaunched: z.boolean(),
});

export const ObsidianVaultStateSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  open: z.boolean(),
  reopened: z.boolean(),
});

export const SyncAppsStatusSchema = z.object({
  checkedAt: z.string(),
  apps: z.array(SyncAppStateSchema),
  obsidian: z.object({
    running: z.boolean(),
    relaunched: z.boolean(),
    rendererCount: z.number().int().nonnegative(),
    vaults: z.array(ObsidianVaultStateSchema),
  }),
  actions: z.array(z.string()),
  error: z.string().nullable(),
});

export type SyncAppsStatus = z.infer<typeof SyncAppsStatusSchema>;

export type DiscoveredObsidianVault = {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly open: boolean;
};

export type SyncAppsDeps = {
  readonly homeDir: string;
  readonly runDir: string;
  readonly platform: NodeJS.Platform;
  readonly now: () => string;
  readonly sleep: (ms: number) => Promise<void>;
  readonly isProcessRunning: (exactName: string) => Promise<boolean>;
  readonly countObsidianRenderers: () => Promise<number>;
  readonly openApp: (appName: string, hidden: boolean) => Promise<void>;
  readonly openUri: (uri: string) => Promise<void>;
  readonly pathExists: (targetPath: string) => Promise<boolean>;
};

async function defaultPathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function defaultIsProcessRunning(exactName: string): Promise<boolean> {
  const res = await spawnAndCapture(["/usr/bin/pgrep", "-x", exactName]);
  return res.exitCode === 0 && res.stdout.trim() !== "";
}

async function defaultCountObsidianRenderers(): Promise<number> {
  const res = await spawnAndCapture([
    "/usr/bin/pgrep",
    "-f",
    String.raw`Obsidian Helper \(Renderer\)`,
  ]);
  if (res.exitCode !== 0) return 0;
  return res.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "").length;
}

async function defaultOpenApp(appName: string, hidden: boolean): Promise<void> {
  const args = hidden
    ? ["/usr/bin/open", "-g", "-j", "-a", appName]
    : ["/usr/bin/open", "-g", "-a", appName];
  const res = await spawnAndCapture(args);
  if (res.exitCode !== 0) {
    throw new Error(
      `Failed to launch ${appName}: ${res.stderr.trim() || res.stdout.trim()}`,
    );
  }
}

async function defaultOpenUri(uri: string): Promise<void> {
  const res = await spawnAndCapture(["/usr/bin/open", "-g", uri]);
  if (res.exitCode !== 0) {
    throw new Error(
      `Failed to open ${uri}: ${res.stderr.trim() || res.stdout.trim()}`,
    );
  }
}

export function createDefaultSyncAppsDeps(
  runDir: string,
  homeDir = os.homedir(),
): SyncAppsDeps {
  return {
    homeDir,
    runDir,
    platform: process.platform,
    now: () => new Date().toISOString(),
    sleep: async (ms: number) => {
      await Bun.sleep(ms);
    },
    isProcessRunning: defaultIsProcessRunning,
    countObsidianRenderers: defaultCountObsidianRenderers,
    openApp: defaultOpenApp,
    openUri: defaultOpenUri,
    pathExists: defaultPathExists,
  };
}

export function obsidianConfigPath(homeDir: string): string {
  return path.join(
    homeDir,
    "Library",
    "Application Support",
    "obsidian",
    "obsidian.json",
  );
}

export function syncAppsStatusPath(runDir: string): string {
  return path.join(runDir, "sync-apps.json");
}

export async function discoverObsidianVaults(
  homeDir: string,
  pathExists: (targetPath: string) => Promise<boolean> = defaultPathExists,
): Promise<readonly DiscoveredObsidianVault[]> {
  let raw: string;
  try {
    raw = await readFile(obsidianConfigPath(homeDir), "utf8");
  } catch {
    return [];
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return [];
  }
  const parsed = ObsidianConfigSchema.safeParse(json);
  if (!parsed.success) return [];

  const vaults: DiscoveredObsidianVault[] = [];
  for (const [id, entry] of Object.entries(parsed.data.vaults)) {
    if (!(await pathExists(entry.path))) continue;
    vaults.push({
      id,
      name: path.basename(entry.path),
      path: entry.path,
      open: entry.open === true,
    });
  }
  return vaults.toSorted((a, b) => a.name.localeCompare(b.name));
}

export function buildObsidianOpenVaultUri(vaultName: string): string {
  return `obsidian://open?vault=${encodeURIComponent(vaultName)}`;
}

async function persistSyncAppsStatus(
  runDir: string,
  status: SyncAppsStatus,
): Promise<void> {
  await mkdir(runDir, { recursive: true, mode: 0o700 });
  const target = syncAppsStatusPath(runDir);
  const tmp = `${target}.tmp-${crypto.randomUUID().slice(0, 8)}`;
  await writeFile(tmp, `${JSON.stringify(status, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  await rename(tmp, target);
}

export async function readSyncAppsStatus(
  config: Pick<IrisDaemonConfig, "runDir">,
): Promise<SyncAppsStatus | null> {
  try {
    const raw = await readFile(syncAppsStatusPath(config.runDir), "utf8");
    const parsed = SyncAppsStatusSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function ensureAppleSyncApps(
  deps: SyncAppsDeps,
  actions: string[],
): Promise<SyncAppsStatus["apps"]> {
  const states: SyncAppsStatus["apps"] = [];
  for (const name of APPLE_SYNC_APPS) {
    const wasRunning = await deps.isProcessRunning(name);
    if (wasRunning) {
      states.push({ name, running: true, relaunched: false });
      continue;
    }
    await deps.openApp(name, true);
    actions.push(`launched:${name}`);
    await deps.sleep(500);
    const runningNow = await deps.isProcessRunning(name);
    states.push({ name, running: runningNow, relaunched: true });
  }
  return states;
}

async function ensureObsidianAndVaults(
  deps: SyncAppsDeps,
  actions: string[],
): Promise<SyncAppsStatus["obsidian"]> {
  let running = await deps.isProcessRunning("Obsidian");
  let relaunched = false;
  if (!running) {
    await deps.openApp("Obsidian", false);
    actions.push("launched:Obsidian");
    relaunched = true;
    await deps.sleep(2500);
    running = await deps.isProcessRunning("Obsidian");
  }

  const initialVaults = await discoverObsidianVaults(
    deps.homeDir,
    deps.pathExists,
  );
  let rendererCount = await deps.countObsidianRenderers();
  const reopenedIds = new Set<string>();

  if (initialVaults.length > 0) {
    const needsAll = rendererCount < initialVaults.length;
    for (const vault of initialVaults) {
      if (!needsAll && vault.open) continue;
      await deps.openUri(buildObsidianOpenVaultUri(vault.name));
      actions.push(`opened-vault:${vault.name}`);
      reopenedIds.add(vault.id);
      await deps.sleep(2000);
    }
    if (reopenedIds.size > 0) {
      rendererCount = await deps.countObsidianRenderers();
    }
  }

  const finalVaults =
    reopenedIds.size > 0
      ? await discoverObsidianVaults(deps.homeDir, deps.pathExists)
      : initialVaults;

  return {
    running,
    relaunched,
    rendererCount,
    vaults: finalVaults.map((vault) => ({
      id: vault.id,
      name: vault.name,
      path: vault.path,
      open: vault.open,
      reopened: reopenedIds.has(vault.id),
    })),
  };
}

export async function ensureSyncApps(
  deps: SyncAppsDeps,
): Promise<SyncAppsStatus> {
  if (deps.platform !== "darwin") {
    const status: SyncAppsStatus = {
      checkedAt: deps.now(),
      apps: [],
      obsidian: {
        running: false,
        relaunched: false,
        rendererCount: 0,
        vaults: [],
      },
      actions: [],
      error: null,
    };
    await persistSyncAppsStatus(deps.runDir, status);
    return status;
  }

  const actions: string[] = [];
  let errorMessage: string | null = null;
  let apps: SyncAppsStatus["apps"] = [];
  let obsidian: SyncAppsStatus["obsidian"] = {
    running: false,
    relaunched: false,
    rendererCount: 0,
    vaults: [],
  };

  try {
    apps = await ensureAppleSyncApps(deps, actions);
    obsidian = await ensureObsidianAndVaults(deps, actions);
  } catch (error: unknown) {
    errorMessage = error instanceof Error ? error.message : String(error);
  }

  const status: SyncAppsStatus = {
    checkedAt: deps.now(),
    apps,
    obsidian,
    actions,
    error: errorMessage,
  };
  await persistSyncAppsStatus(deps.runDir, status);
  return status;
}
