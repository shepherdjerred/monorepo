import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { AgentsRegistryError } from "@shepherdjerred/agent-identity/client";
import { detectNativeSession } from "@shepherdjerred/agent-identity/detect";
import { AgentKeySchema } from "@shepherdjerred/agent-identity/schema";
import { z } from "zod";
import type { AgentsClient } from "#lib/agent/client.ts";
import type { UpsertPlanInput } from "@shepherdjerred/agent-identity/registry-contract";
import {
  defaultAgentReporterPaths,
  LocalSessionRecordSchema,
  readJsonDirectory,
  readRegisteredPlans,
} from "#lib/agent/state.ts";
import { sha256Hex, type Sealer } from "./crypto.ts";
import { writePrivateFile } from "./manifest.ts";
import type { ObjectStore } from "./object-store.ts";
import { registerAntigravityChildren } from "./plan-children.ts";

export const PLAN_BLOB_PREFIX = "plans/v1/";

export type DiscoveredPlanFile = {
  readonly sourcePath: string;
  readonly agentKey: string;
  readonly title?: string | undefined;
  readonly origin: "registered" | "env" | "claude" | "antigravity";
};

const PlanSyncEntrySchema = z.object({
  sha256: z.string(),
  s3Key: z.string(),
  agentKey: z.string(),
  bytes: z.number().int().nonnegative(),
  syncedAt: z.string(),
});
const PlanSyncStateSchema = z.object({
  version: z.literal(1),
  files: z.record(z.string(), PlanSyncEntrySchema),
});
type PlanSyncState = z.infer<typeof PlanSyncStateSchema>;

export type PlanSyncAgentsClient = Pick<AgentsClient, "upsertPlan"> &
  Partial<Pick<AgentsClient, "register">>;

export type PlanSyncOptions = {
  readonly home: string;
  readonly machineId: string;
  readonly store: ObjectStore;
  readonly seal: Sealer;
  readonly statePath: string;
  readonly plansFile?: string | undefined;
  readonly sessionsDir?: string | undefined;
  readonly environment?:
    | Readonly<Record<string, string | undefined>>
    | undefined;
  readonly agentsClient?: PlanSyncAgentsClient | null | undefined;
  readonly now?: (() => Date) | undefined;
  readonly log?: ((line: string) => void) | undefined;
};

export type PlanSyncReport = {
  readonly scanned: number;
  readonly uploaded: number;
  readonly skipped: number;
  readonly registered: number;
  readonly uploadedBytes: number;
  readonly errors: readonly {
    readonly sourcePath: string;
    readonly message: string;
  }[];
};

function sanitizeKeySegment(value: string): string {
  return value.replaceAll("/", "_").replaceAll("..", "_");
}

export function planS3Key(
  machineId: string,
  agentKey: string,
  sha256: string,
): string {
  return `${PLAN_BLOB_PREFIX}${sanitizeKeySegment(machineId)}/${sanitizeKeySegment(agentKey)}/${sha256}.md.age`;
}

export function extractPlanTitle(markdown: string, sourcePath: string): string {
  for (const rawLine of markdown.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line.startsWith("#")) continue;
    const stripped = line.replace(/^#{1,6}[ \t]+/u, "").trim();
    if (stripped !== line && stripped.length > 0) {
      return stripped.slice(0, 500);
    }
  }
  const base = path.basename(sourcePath, path.extname(sourcePath)).trim();
  return (base.length > 0 ? base : "plan").slice(0, 500);
}

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}

async function walkMarkdownFiles(dir: string): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const entry of entries.toSorted((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await walkMarkdownFiles(fullPath)));
    } else if (entry.isFile() && entry.name.endsWith(".md")) {
      files.push(fullPath);
    }
  }
  return files;
}

function normalizeAgentKey(raw: string | undefined, fallback: string): string {
  return raw !== undefined && AgentKeySchema.safeParse(raw).success
    ? raw
    : fallback;
}

function safeSlug(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9._-]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");
  return cleaned.length > 0 ? cleaned.slice(0, 120) : "plan";
}

async function scanAntigravityBrainDir(
  brainDir: string,
): Promise<DiscoveredPlanFile[]> {
  let conversations;
  try {
    conversations = await readdir(brainDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: DiscoveredPlanFile[] = [];
  for (const conv of conversations.toSorted((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!conv.isDirectory()) continue;
    const agentKey = normalizeAgentKey(
      `antigravity:${conv.name}`,
      `antigravity:${safeSlug(conv.name)}`,
    );
    for (const fileName of ["implementation_plan.md", "walkthrough.md"]) {
      const candidate = path.join(brainDir, conv.name, fileName);
      if (await isRegularFile(candidate)) {
        found.push({
          sourcePath: path.resolve(candidate),
          agentKey,
          origin: "antigravity",
        });
      }
    }
  }
  return found;
}

async function discoverAntigravityPlans(
  home: string,
): Promise<DiscoveredPlanFile[]> {
  const geminiDir = path.join(home, ".gemini");
  let rootEntries;
  try {
    rootEntries = await readdir(geminiDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found: DiscoveredPlanFile[] = [];
  for (const rootEntry of rootEntries.toSorted((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    if (!rootEntry.isDirectory() || !rootEntry.name.startsWith("antigravity")) {
      continue;
    }
    const brainDir = path.join(geminiDir, rootEntry.name, "brain");
    found.push(...(await scanAntigravityBrainDir(brainDir)));
  }
  return found;
}

async function discoverEnvPlan(
  env: Readonly<Record<string, string | undefined>>,
  fallbackKey: string,
): Promise<DiscoveredPlanFile | null> {
  const envPlan = (env["AGENT_PLAN"] ?? env["TRACKER_ACTOR_PLAN"])?.trim();
  if (envPlan === undefined || envPlan.length === 0) return null;
  if (!(await isRegularFile(envPlan))) return null;
  let sessionKey: string | undefined;
  try {
    const native = detectNativeSession(env);
    if (native !== null) sessionKey = `${native.harness}:${native.sessionId}`;
  } catch {
    sessionKey = undefined;
  }
  return {
    sourcePath: path.resolve(envPlan),
    agentKey: normalizeAgentKey(
      env["AGENT_KEY"] ?? env["TRACKER_ACTOR_KEY"] ?? sessionKey,
      fallbackKey,
    ),
    origin: "env",
  };
}

async function discoverClaudePlans(
  home: string,
  sessionsDir: string,
  fallbackKey: string,
): Promise<DiscoveredPlanFile[]> {
  const localSessions = await readJsonDirectory(
    sessionsDir,
    LocalSessionRecordSchema,
  );
  const sessionByPlan = new Map<string, string>();
  for (const session of localSessions) {
    if (session.plan !== undefined) {
      sessionByPlan.set(path.resolve(session.plan), session.agentKey);
    }
  }
  const files = await walkMarkdownFiles(path.join(home, ".claude", "plans"));
  return files.map((filePath) => {
    const resolved = path.resolve(filePath);
    const stem = path.basename(resolved, ".md");
    const mappedKey =
      sessionByPlan.get(resolved) ?? `claude-code:${safeSlug(stem)}`;
    return {
      sourcePath: resolved,
      agentKey: normalizeAgentKey(mappedKey, fallbackKey),
      origin: "claude" as const,
    };
  });
}

export async function discoverPlanFiles(options: {
  readonly home: string;
  readonly machineId: string;
  readonly plansFile?: string | undefined;
  readonly sessionsDir?: string | undefined;
  readonly environment?:
    | Readonly<Record<string, string | undefined>>
    | undefined;
}): Promise<DiscoveredPlanFile[]> {
  const reporterPaths = defaultAgentReporterPaths(options.home);
  const plansFile = options.plansFile ?? reporterPaths.plansFile;
  const sessionsDir = options.sessionsDir ?? reporterPaths.sessionsDir;
  const env = options.environment ?? Bun.env;
  const fallbackKey = `machine:${options.machineId}`;

  const byPath = new Map<string, DiscoveredPlanFile>();
  const add = (item: DiscoveredPlanFile): void => {
    const resolved = path.resolve(item.sourcePath);
    if (!byPath.has(resolved)) {
      byPath.set(resolved, { ...item, sourcePath: resolved });
    }
  };

  for (const item of await readRegisteredPlans(plansFile)) {
    if (await isRegularFile(item.path)) {
      add({
        sourcePath: item.path,
        agentKey: normalizeAgentKey(item.agentKey, fallbackKey),
        ...(item.title === undefined ? {} : { title: item.title }),
        origin: "registered",
      });
    }
  }

  const envPlan = await discoverEnvPlan(env, fallbackKey);
  if (envPlan !== null) add(envPlan);

  for (const item of await discoverClaudePlans(
    options.home,
    sessionsDir,
    fallbackKey,
  )) {
    add(item);
  }

  for (const item of await discoverAntigravityPlans(options.home)) {
    add(item);
  }

  return [...byPath.values()].toSorted((a, b) =>
    a.sourcePath.localeCompare(b.sourcePath),
  );
}

async function readPlanSyncState(statePath: string): Promise<PlanSyncState> {
  try {
    const file = Bun.file(statePath);
    if (!(await file.exists())) return { version: 1, files: {} };
    const parsed = PlanSyncStateSchema.safeParse(JSON.parse(await file.text()));
    return parsed.success ? parsed.data : { version: 1, files: {} };
  } catch {
    return { version: 1, files: {} };
  }
}

async function upsertPlanWithAutoRegister(
  client: PlanSyncAgentsClient,
  upsertInput: UpsertPlanInput,
): Promise<void> {
  try {
    await client.upsertPlan(upsertInput);
  } catch (error: unknown) {
    if (
      !(error instanceof AgentsRegistryError) ||
      error.trpcCode !== "NOT_FOUND" ||
      client.register === undefined
    ) {
      throw error;
    }
    const harness = upsertInput.agentKey.split(":")[0] ?? "unknown";
    await client.register({
      createOnly: true,
      agent: {
        key: upsertInput.agentKey,
        kind: "agent",
        name: harness,
        metadata: {
          harness,
          ...(upsertInput.machineId === undefined
            ? {}
            : { machineId: upsertInput.machineId }),
          plan: upsertInput.sourcePath,
        },
      },
      status: "ended",
      source: "brim-sync:plans",
    });
    await client.upsertPlan(upsertInput);
  }
}

export async function syncPlanFiles(
  options: PlanSyncOptions,
): Promise<PlanSyncReport> {
  const nowIso = (options.now ?? (() => new Date()))().toISOString();
  const state = await readPlanSyncState(options.statePath);
  const discovered = await discoverPlanFiles({
    home: options.home,
    machineId: options.machineId,
    plansFile: options.plansFile,
    sessionsDir: options.sessionsDir,
    environment: options.environment,
  });

  let uploaded = 0;
  let skipped = 0;
  let registered = 0;
  let uploadedBytes = 0;
  let dirty = false;
  const errors: { sourcePath: string; message: string }[] = [];
  if (options.agentsClient !== undefined && options.agentsClient !== null) {
    errors.push(
      ...(await registerAntigravityChildren(
        options.home,
        options.agentsClient,
        nowIso,
      )),
    );
  }

  for (const plan of discovered) {
    try {
      const rawBytes = await Bun.file(plan.sourcePath).bytes();
      const sha256 = sha256Hex(rawBytes);
      const s3Key = planS3Key(options.machineId, plan.agentKey, sha256);
      const existing = state.files[plan.sourcePath];
      if (existing?.sha256 === sha256 && existing.s3Key === s3Key) {
        skipped += 1;
        continue;
      }

      const sealed = await options.seal(rawBytes);
      await options.store.put(s3Key, sealed);
      uploaded += 1;
      uploadedBytes += rawBytes.byteLength;

      if (options.agentsClient !== undefined && options.agentsClient !== null) {
        const markdown = new TextDecoder("utf-8").decode(rawBytes);
        await upsertPlanWithAutoRegister(options.agentsClient, {
          agentKey: plan.agentKey,
          title: plan.title ?? extractPlanTitle(markdown, plan.sourcePath),
          sourcePath: plan.sourcePath,
          machineId: options.machineId,
          s3Key,
          sha256,
          bytes: rawBytes.byteLength,
        });
        registered += 1;
      }

      state.files[plan.sourcePath] = {
        sha256,
        s3Key,
        agentKey: plan.agentKey,
        bytes: rawBytes.byteLength,
        syncedAt: nowIso,
      };
      dirty = true;
      options.log?.(`plan synced: ${plan.sourcePath} -> ${s3Key}`);
    } catch (error: unknown) {
      errors.push({
        sourcePath: plan.sourcePath,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  if (dirty) {
    await writePrivateFile(
      options.statePath,
      `${JSON.stringify(state, null, 2)}\n`,
    );
  }

  return {
    scanned: discovered.length,
    uploaded,
    skipped,
    registered,
    uploadedBytes,
    errors,
  };
}

export function formatPlanSyncSummary(
  report: PlanSyncReport,
  formatBytes: (bytes: number) => string,
): string | null {
  return report.scanned === 0 && report.errors.length === 0
    ? null
    : `plans: ${String(report.scanned)} scanned, ${String(report.uploaded)} uploaded (${formatBytes(report.uploadedBytes)}), ${String(report.skipped)} unchanged, ${String(report.registered)} registered`;
}

export function printPlanSyncReport(
  report: PlanSyncReport,
  formatBytes: (bytes: number) => string,
): void {
  const summary = formatPlanSyncSummary(report, formatBytes);
  if (summary !== null) console.log(summary);
  for (const err of report.errors) {
    console.error(`plans: ${err.sourcePath}: ${err.message}`);
  }
}
