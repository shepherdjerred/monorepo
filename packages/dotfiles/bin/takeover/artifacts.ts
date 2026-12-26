// Session transcript and plan file discovery for detached Herdr takeovers.
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

export type SessionArtifacts = {
  readonly agentKey: string | null;
  readonly harness: string | null;
  readonly sessionId: string | null;
  readonly sessionFile: string | null;
  readonly planFiles: readonly string[];
  readonly model: string | null;
  readonly effort: string | null;
  readonly planMode: boolean;
};

export type SessionRecord = {
  readonly agentKey?: string | null;
  readonly harness?: string | null;
  readonly sessionId?: string | null;
  readonly sessionFile?: string | null;
  readonly cwd?: string | null;
  readonly hcTerminal?: string | null;
  readonly model?: string | null;
  readonly effort?: string | null;
  readonly updatedAt?: string | null;
  readonly startedAt?: string | null;
};

const CLAUDE_PLAN_RE =
  /(?:\/|[A-Za-z]:\\)[^"'\s\\]*(?:\/|\\)\.claude(?:\/|\\)plans(?:\/|\\)[^"'\s\\]+\.md/gu;

function normPath(value: string): string {
  return value.replaceAll("\\", "/").replace(/\/+$/u, "");
}

function asNonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

export function detectPlanMode(argv: readonly string[] | undefined): boolean {
  const list = argv ?? [];
  for (let i = 0; i < list.length; i++) {
    const arg = list[i] ?? "";
    const next = list[i + 1] ?? "";
    if (
      (arg === "--permission-mode" || arg === "--mode") &&
      next.trim().toLowerCase() === "plan"
    ) {
      return true;
    }
    if (
      /^--(?:permission-mode|mode)=plan$/iu.test(arg) ||
      /\s--(?:permission-mode|mode)[= ]plan\b/iu.test(arg)
    ) {
      return true;
    }
  }
  return false;
}

export function selectSessionRecord(
  records: readonly SessionRecord[],
  target: { readonly terminal: string; readonly cwd: string },
): SessionRecord | null {
  const bare = target.terminal.includes("/")
    ? target.terminal.slice(target.terminal.lastIndexOf("/") + 1)
    : target.terminal;
  const targetCwd = normPath(target.cwd);
  const matching = records.filter((r) => asNonEmpty(r.hcTerminal) === bare);
  if (matching.length === 0) return null;
  const rankTime = (r: SessionRecord) =>
    Date.parse(r.updatedAt ?? r.startedAt ?? "") || 0;
  matching.sort((a, b) => {
    const aCwd = a.cwd != null && normPath(a.cwd) === targetCwd ? 1 : 0;
    const bCwd = b.cwd != null && normPath(b.cwd) === targetCwd ? 1 : 0;
    if (bCwd !== aCwd) return bCwd - aCwd;
    return rankTime(b) - rankTime(a);
  });
  return matching[0] ?? null;
}

export function extractClaudePlanPaths(jsonlText: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const match of jsonlText.matchAll(CLAUDE_PLAN_RE)) {
    const found = match[0];
    if (!seen.has(found)) {
      seen.add(found);
      out.push(found);
    }
  }
  return out;
}

async function isFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}

async function readJsonSafe(filePath: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(filePath, "utf8"));
  } catch {
    return null;
  }
}

function objectEntriesOf(value: unknown): Map<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return new Map<string, unknown>(Object.entries(value));
}

async function listRegisteredPlansForAgent(
  homeDir: string,
  agentKey: string,
): Promise<string[]> {
  const raw = await readJsonSafe(
    path.join(homeDir, ".local/state/agent-reporter/plans.json"),
  );
  const items: unknown[] = Array.isArray(raw) ? raw : [];
  const out: string[] = [];
  for (const item of items) {
    const m = objectEntriesOf(item);
    if (m?.get("agentKey") === agentKey) {
      const p = asNonEmpty(m.get("path"));
      if (p !== null) out.push(p);
    }
  }
  return out;
}

async function listAgyBrainPlans(
  homeDir: string,
  sessionId: string,
): Promise<string[]> {
  const dir = path.join(homeDir, ".gemini/antigravity-cli/brain", sessionId);
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }
  return entries
    .filter((name) => name.endsWith(".md") && name !== "walkthrough.md")
    .sort((a, b) => {
      const aPlan = a.toLowerCase().includes("plan") ? 0 : 1;
      const bPlan = b.toLowerCase().includes("plan") ? 0 : 1;
      return aPlan - bPlan || a.localeCompare(b);
    })
    .map((name) => path.join(dir, name));
}

async function readSessionRecords(homeDir: string): Promise<SessionRecord[]> {
  const sessionsDir = path.join(
    homeDir,
    ".local/state/agent-reporter/sessions",
  );
  const records: SessionRecord[] = [];
  let names: string[];
  try {
    names = await readdir(sessionsDir);
  } catch {
    return records;
  }
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const m = objectEntriesOf(await readJsonSafe(path.join(sessionsDir, name)));
    if (m === null) continue;
    records.push({
      agentKey: asNonEmpty(m.get("agentKey")),
      harness: asNonEmpty(m.get("harness")),
      sessionId: asNonEmpty(m.get("sessionId")),
      sessionFile: asNonEmpty(m.get("sessionFile")),
      cwd: asNonEmpty(m.get("cwd")),
      hcTerminal: asNonEmpty(m.get("hcTerminal")),
      model: asNonEmpty(m.get("model")),
      effort: asNonEmpty(m.get("effort")),
      updatedAt: asNonEmpty(m.get("updatedAt")),
      startedAt: asNonEmpty(m.get("startedAt")),
    });
  }
  return records;
}

async function resolveExistingPlanFiles(params: {
  readonly homeDir: string;
  readonly agentKey: string | null;
  readonly harness: string | null;
  readonly sessionId: string | null;
  readonly sessionFile: string | null;
}): Promise<string[]> {
  const candidates: string[] = [];
  if (params.agentKey !== null) {
    candidates.push(
      ...(await listRegisteredPlansForAgent(params.homeDir, params.agentKey)),
    );
  }
  if (params.harness === "antigravity" && params.sessionId !== null) {
    candidates.push(
      ...(await listAgyBrainPlans(params.homeDir, params.sessionId)),
    );
  }
  if (params.harness === "claude-code" && params.sessionFile !== null) {
    try {
      candidates.push(
        ...extractClaudePlanPaths(await readFile(params.sessionFile, "utf8")),
      );
    } catch {
      // Unreadable transcript.
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of candidates) {
    const key = normPath(candidate);
    if (!seen.has(key) && (await isFile(candidate))) {
      seen.add(key);
      out.push(candidate);
    }
  }
  return out;
}

export async function discoverLocalSessionArtifacts(params: {
  readonly homeDir: string;
  readonly terminal: string;
  readonly cwd: string;
  readonly sourceArgv?: readonly string[];
}): Promise<SessionArtifacts | null> {
  const planMode = detectPlanMode(params.sourceArgv);
  const records = await readSessionRecords(params.homeDir);
  const rec = selectSessionRecord(records, {
    terminal: params.terminal,
    cwd: params.cwd,
  });
  if (rec === null) {
    return planMode
      ? {
          agentKey: null,
          harness: null,
          sessionId: null,
          sessionFile: null,
          planFiles: [],
          model: null,
          effort: null,
          planMode: true,
        }
      : null;
  }
  const rawSessionFile = asNonEmpty(rec.sessionFile);
  const sessionFile =
    rawSessionFile !== null && (await isFile(rawSessionFile))
      ? rawSessionFile
      : null;
  const agentKey = asNonEmpty(rec.agentKey);
  const sessionId = asNonEmpty(rec.sessionId);
  const harness = asNonEmpty(rec.harness);
  const planFiles = await resolveExistingPlanFiles({
    homeDir: params.homeDir,
    agentKey,
    harness,
    sessionId,
    sessionFile,
  });
  return {
    agentKey,
    harness,
    sessionId,
    sessionFile,
    planFiles,
    model: asNonEmpty(rec.model),
    effort: asNonEmpty(rec.effort),
    planMode,
  };
}
