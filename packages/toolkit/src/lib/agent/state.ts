import { chmod, mkdir, readdir, rename, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";

export type AgentReporterPaths = {
  readonly home: string;
  readonly root: string;
  readonly sessionsDir: string;
  readonly worktreesDir: string;
  readonly plansFile: string;
  readonly daemonStateFile: string;
  readonly logsDir: string;
  readonly launchAgent: string;
  readonly codexRestartIdentitiesDir: string;
};

export function defaultAgentReporterPaths(
  home = os.homedir(),
): AgentReporterPaths {
  const root = path.join(home, ".local", "state", "agent-reporter");
  return {
    home,
    root,
    sessionsDir: path.join(root, "sessions"),
    worktreesDir: path.join(root, "worktrees"),
    plansFile: path.join(root, "plans.json"),
    daemonStateFile: path.join(root, "daemon-state.json"),
    logsDir: path.join(root, "logs"),
    launchAgent: path.posix.join(
      home,
      "Library",
      "LaunchAgents",
      "com.jerred.agent-reporter.plist",
    ),
    codexRestartIdentitiesDir: path.join(
      home,
      ".local",
      "state",
      "codex-theme-restart",
      "identities",
    ),
  };
}

export const LocalSessionRecordSchema = z.looseObject({
  agentKey: z.string().min(1),
  harness: z.string().min(1),
  sessionId: z.string().min(1),
  harnessVersion: z.string().optional(),
  model: z.string().optional(),
  effort: z.string().optional(),
  modelSource: z.literal("live").optional(),
  effortSource: z.literal("live").optional(),
  sessionFile: z.string().optional(),
  cwd: z.string().optional(),
  worktree: z.string().optional(),
  branch: z.string().optional(),
  hostname: z.string().optional(),
  machineId: z.string().optional(),
  launchId: z.string().optional(),
  hcTerminal: z.string().optional(),
  hcAddress: z.string().optional(),
  herdrCoreId: z.string().optional(),
  herdrSpace: z.string().optional(),
  herdrSpaceName: z.string().optional(),
  herdrTab: z.string().optional(),
  herdrTabName: z.string().optional(),
  herdrPane: z.string().optional(),
  parentKey: z.string().optional(),
  plan: z.string().optional(),
  startedAt: z.string().optional(),
  updatedAt: z.string().optional(),
});
export type LocalSessionRecord = z.infer<typeof LocalSessionRecordSchema>;

export const LocalWorktreeRecordSchema = z.looseObject({
  path: z.string().min(1),
  repo: z.string().optional(),
  branch: z.string().optional(),
  headSha: z.string().optional(),
  dirty: z.boolean().optional(),
  agentKey: z.string().optional(),
  hcTerminal: z.string().optional(),
  hcAddress: z.string().optional(),
  createdByAgent: z.boolean().optional(),
  isHerdrPool: z.boolean().optional(),
  updatedAt: z.string().optional(),
});
export type LocalWorktreeRecord = z.infer<typeof LocalWorktreeRecordSchema>;

export const RegisteredPlanRecordSchema = z.object({
  path: z.string().min(1),
  agentKey: z.string().min(1),
  title: z.string().optional(),
  recordedAt: z.string(),
});
export type RegisteredPlanRecord = z.infer<typeof RegisteredPlanRecordSchema>;

const RegisteredPlansFileSchema = z.union([
  z.array(RegisteredPlanRecordSchema),
  z.object({ plans: z.array(RegisteredPlanRecordSchema) }),
]);

export const DaemonTerminalSnapshotSchema = z.object({
  herdrCoreId: z.string().min(1),
  hcTerminal: z.string().min(1),
  hcAddress: z.string().min(1),
  agentKey: z.string().optional(),
});
export type DaemonTerminalSnapshot = z.infer<
  typeof DaemonTerminalSnapshotSchema
>;

export const UploadedPlanRecordSchema = z.object({
  agentKey: z.string().min(1),
  sourcePath: z.string().min(1),
  sha256: z.string().min(1),
  uploadedAt: z.string().optional(),
});
export type UploadedPlanRecord = z.infer<typeof UploadedPlanRecordSchema>;

export const DaemonStateSchema = z.object({
  updatedAt: z.string(),
  liveTerminals: z.array(DaemonTerminalSnapshotSchema),
  uploadedPlans: z.array(UploadedPlanRecordSchema).optional(),
  lastMainRepoSyncAt: z.string().optional(),
});
export type DaemonState = z.infer<typeof DaemonStateSchema>;

/**
 * File key for an identity-hook session. It never uses the bare Herdr terminal
 * id: the local usage hook already writes and deletes `<terminal>.json`.
 */
export function localSessionFileKey(
  _env: Readonly<Record<string, string | undefined>>,
  harness: string,
  sessionId: string,
): string {
  return `identity-${harness}-${sessionId}`;
}

export function sanitizeStateFileKey(raw: string): string {
  const safe = raw.replaceAll(/[^\w.-]+/gu, "_").replaceAll(/^\.+|\.+$/gu, "");
  return safe.length === 0 ? "session" : safe.slice(0, 180);
}

export async function writePrivateJson(
  filePath: string,
  value: unknown,
): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tempPath = `${filePath}.${String(process.pid)}.${String(Date.now())}.tmp`;
  await Bun.write(tempPath, `${JSON.stringify(value, null, 2)}\n`);
  if (process.platform !== "win32") {
    await chmod(tempPath, 0o600);
  }
  await rename(tempPath, filePath);
}

export async function readJsonDirectory<T>(
  dirPath: string,
  schema: z.ZodType<T>,
): Promise<T[]> {
  let names: string[];
  try {
    names = await readdir(dirPath);
  } catch {
    return [];
  }
  const items: T[] = [];
  for (const name of names.toSorted()) {
    if (!name.endsWith(".json")) continue;
    try {
      const text = await Bun.file(path.join(dirPath, name)).text();
      const parsed = schema.safeParse(JSON.parse(text));
      if (parsed.success) items.push(parsed.data);
    } catch {
      // Ignore corrupt or concurrently-replaced state files.
    }
  }
  return items;
}

export async function writeLocalSessionRecord(
  sessionsDir: string,
  fileKey: string,
  record: LocalSessionRecord,
): Promise<string> {
  const filePath = path.join(
    sessionsDir,
    `${sanitizeStateFileKey(fileKey)}.json`,
  );
  await writePrivateJson(filePath, record);
  return filePath;
}

export async function removeLocalSessionRecord(
  sessionsDir: string,
  fileKey: string,
): Promise<void> {
  const filePath = path.join(
    sessionsDir,
    `${sanitizeStateFileKey(fileKey)}.json`,
  );
  await rm(filePath, { force: true });
}

export async function readLocalSessionRecord(
  sessionsDir: string,
  fileKey: string,
): Promise<LocalSessionRecord | undefined> {
  return readLocalJson(
    path.join(sessionsDir, `${sanitizeStateFileKey(fileKey)}.json`),
    LocalSessionRecordSchema,
  );
}

export async function readLocalJson<T>(
  filePath: string,
  schema: z.ZodType<T>,
): Promise<T | undefined> {
  try {
    const value: unknown = JSON.parse(await Bun.file(filePath).text());
    const parsed = schema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
  } catch {
    // Local producers may have disappeared or may still be replacing a file.
    return undefined;
  }
}

export async function readRegisteredPlans(
  plansFile: string,
): Promise<RegisteredPlanRecord[]> {
  try {
    const file = Bun.file(plansFile);
    if (!(await file.exists())) return [];
    const raw: unknown = JSON.parse(await file.text());
    const parsed = RegisteredPlansFileSchema.safeParse(raw);
    if (!parsed.success) return [];
    return Array.isArray(parsed.data) ? parsed.data : parsed.data.plans;
  } catch {
    return [];
  }
}

export async function recordRegisteredPlan(
  plansFile: string,
  entry: RegisteredPlanRecord,
): Promise<RegisteredPlanRecord[]> {
  const resolvedPath = path.resolve(entry.path);
  const existing = await readRegisteredPlans(plansFile);
  const filtered = existing.filter(
    (item) => path.resolve(item.path) !== resolvedPath,
  );
  const next: RegisteredPlanRecord[] = [
    ...filtered,
    { ...entry, path: resolvedPath },
  ];
  await writePrivateJson(plansFile, next);
  return next;
}

export async function readDaemonState(
  daemonStateFile: string,
): Promise<DaemonState | null> {
  try {
    const file = Bun.file(daemonStateFile);
    if (!(await file.exists())) return null;
    const parsed = DaemonStateSchema.safeParse(JSON.parse(await file.text()));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export async function writeDaemonState(
  daemonStateFile: string,
  state: DaemonState,
): Promise<void> {
  await writePrivateJson(daemonStateFile, state);
}

export async function persistDaemonState(params: {
  readonly filePath: string;
  readonly observedAt: string;
  readonly liveTerminals: DaemonTerminalSnapshot[];
  readonly uploadedPlans: readonly UploadedPlanRecord[];
  readonly lastMainRepoSyncAt?: string | undefined;
  readonly warnings: string[];
}): Promise<void> {
  try {
    await writeDaemonState(params.filePath, {
      updatedAt: params.observedAt,
      liveTerminals: params.liveTerminals,
      ...(params.uploadedPlans.length === 0
        ? {}
        : { uploadedPlans: [...params.uploadedPlans] }),
      ...(params.lastMainRepoSyncAt === undefined
        ? {}
        : { lastMainRepoSyncAt: params.lastMainRepoSyncAt }),
    });
  } catch (error: unknown) {
    params.warnings.push(
      `Failed to persist daemon state: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
