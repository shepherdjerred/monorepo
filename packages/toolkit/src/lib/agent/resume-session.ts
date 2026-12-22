import { Database } from "bun:sqlite";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { validSessionId } from "./resume-command.ts";
import {
  defaultAgentReporterPaths,
  LocalSessionRecordSchema,
  sanitizeStateFileKey,
} from "./state.ts";

type SessionContext = {
  readonly home: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly explicitId: string | null;
  readonly pid?: number;
};

export type SessionClaim =
  | "none"
  | "ambiguous"
  | { readonly sessionId: string };

function claimSession(ids: readonly string[]): SessionClaim {
  const unique = [...new Set(ids)];
  if (unique.length !== 1) {
    return unique.length === 0 ? "none" : "ambiguous";
  }
  const sessionId = unique[0];
  return sessionId === undefined ? "none" : { sessionId };
}

async function readRecord(file: string): Promise<unknown> {
  return JSON.parse(await Bun.file(file).text());
}

async function terminalLaunchSession(
  sessionsDir: string,
  terminal: string,
  launchId: string,
): Promise<string | null> {
  const file = path.join(sessionsDir, `${sanitizeStateFileKey(terminal)}.json`);
  try {
    const parsed = LocalSessionRecordSchema.safeParse(await readRecord(file));
    // A record left by an earlier launch in this terminal must not be reported.
    if (parsed.success && parsed.data.launchId === launchId) {
      return parsed.data.sessionId;
    }
  } catch {
    // The local-only hook has not run yet.
  }
  return null;
}

function isIdentityFile(name: string): boolean {
  return name.startsWith("identity-") && name.endsWith(".json");
}

async function identitySessionId(
  file: string,
  terminal: string,
  launchId: string,
): Promise<string | null> {
  try {
    const parsed = LocalSessionRecordSchema.safeParse(await readRecord(file));
    if (!parsed.success) return null;
    if (parsed.data.hcTerminal !== terminal) return null;
    if (parsed.data.launchId !== launchId) return null;
    return parsed.data.sessionId;
  } catch {
    // A partial write is skipped.
    return null;
  }
}

async function identitySessionIds(
  sessionsDir: string,
  terminal: string,
  launchId: string,
): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(sessionsDir);
  } catch {
    return [];
  }
  const matched: string[] = [];
  for (const name of names) {
    if (!isIdentityFile(name)) continue;
    const sessionId = await identitySessionId(
      path.join(sessionsDir, name),
      terminal,
      launchId,
    );
    if (sessionId !== null) matched.push(sessionId);
  }
  return matched;
}

/**
 * Claude Code, Cursor, and Codex publish the foreground conversation in
 * `<terminal>.json` (`identity-hook --local-only`) and in
 * `identity-<harness>-<session>.json` (the hook macOS runs). The terminal
 * file matches on `AGENT_LAUNCH_ID`. An identity file must also name this
 * terminal. Several sessions for one launch are not a guess.
 */
export async function claimIdentityRecord(
  ctx: SessionContext,
): Promise<SessionClaim> {
  const terminal = ctx.env["HC_TERMINAL_ID"];
  const launchId = ctx.env["AGENT_LAUNCH_ID"];
  if (
    terminal === undefined ||
    terminal === "" ||
    launchId === undefined ||
    launchId === ""
  ) {
    return "none";
  }
  const sessionsDir = defaultAgentReporterPaths(ctx.home).sessionsDir;
  const terminalSession = await terminalLaunchSession(
    sessionsDir,
    terminal,
    launchId,
  );
  if (terminalSession !== null) return { sessionId: terminalSession };
  return claimSession(
    await identitySessionIds(sessionsDir, terminal, launchId),
  );
}

/** A matching record's session id, or null when none or several match. */
export async function resolveFromIdentityRecord(
  ctx: SessionContext,
): Promise<string | null> {
  const claimed = await claimIdentityRecord(ctx);
  return typeof claimed === "object" ? claimed.sessionId : null;
}

/**
 * Claude keeps the launch line's `--resume` id until a hook record
 * for this process exists. A later record replaces it, including after
 * `/resume` or `/new`. Several records for one launch stay unreported.
 */
export async function resolveHookedAgent(
  ctx: SessionContext,
): Promise<string | null> {
  const claimed = await claimIdentityRecord(ctx);
  if (claimed === "ambiguous") return null;
  if (claimed !== "none") return claimed.sessionId;
  return ctx.explicitId;
}

const GrokActiveSessionSchema = z.looseObject({
  session_id: z.string(),
  pid: z.number(),
});

function agentPid(ctx: SessionContext): number | undefined {
  if (ctx.pid === undefined || !Number.isInteger(ctx.pid) || ctx.pid <= 0) {
    return undefined;
  }
  return ctx.pid;
}

async function grokSessionsForPid(
  home: string,
  pid: number,
): Promise<string[] | undefined> {
  const file = path.join(home, ".grok", "active_sessions.json");
  let json: unknown;
  try {
    json = await readRecord(file);
  } catch {
    return undefined;
  }
  const parsed = z.array(GrokActiveSessionSchema).safeParse(json);
  if (!parsed.success) return undefined;
  const ids: string[] = [];
  for (const row of parsed.data) {
    if (row.pid !== pid) continue;
    const sessionId = validSessionId(row.session_id);
    if (sessionId !== null) ids.push(sessionId);
  }
  return ids;
}

/**
 * Current Grok writes `~/.grok/active_sessions.json` with this process's pid.
 * One entry is the live conversation, including after a new chat. Several
 * entries for the same pid are not a guess. No entry leaves the older
 * `summary.json` rule in place.
 */
export async function claimGrokPid(
  ctx: SessionContext,
): Promise<string | null | undefined> {
  const pid = agentPid(ctx);
  if (pid === undefined) return undefined;
  const ids = await grokSessionsForPid(ctx.home, pid);
  if (ids === undefined) return undefined;
  const claimed = claimSession(ids);
  if (claimed === "none") return undefined;
  if (claimed === "ambiguous") return null;
  return claimed.sessionId;
}

const UsageSessionRecordSchema = z.object({
  launchId: z.string().min(1),
  session: z.object({
    provider: z.string().min(1),
    sessionId: z.string().optional(),
  }),
});

/**
 * The shared status-line helper (`agent-statusline.mjs`) writes
 * `~/.local/state/agent-reporter/usage/<terminal>.json` with `AGENT_LAUNCH_ID`
 * and the harness's live `sessionId`. Matching on `launchId` and `provider`
 * binds the conversation to this exact launch, including `-i` launches,
 * `/resume`, `/new`, and concurrent agents in the same cwd.
 */
export async function claimUsageRecord(
  ctx: SessionContext,
  expectedProvider: string,
): Promise<string | null> {
  const terminal = ctx.env["HC_TERMINAL_ID"];
  const launchId = ctx.env["AGENT_LAUNCH_ID"];
  if (
    terminal === undefined ||
    terminal === "" ||
    launchId === undefined ||
    launchId === ""
  ) {
    return null;
  }
  const file = path.join(
    defaultAgentReporterPaths(ctx.home).root,
    "usage",
    `${sanitizeStateFileKey(terminal)}.json`,
  );
  try {
    const parsed = UsageSessionRecordSchema.safeParse(await readRecord(file));
    if (
      !parsed.success ||
      parsed.data.launchId !== launchId ||
      parsed.data.session.provider !== expectedProvider
    ) {
      return null;
    }
    return validSessionId(parsed.data.session.sessionId);
  } catch {
    // Status line has not written a usage snapshot for this terminal yet.
    return null;
  }
}

function stripWinExtendedPrefix(value: string): string {
  if (/^(?:\\\\\?\\|\/\/\?\/)UNC[\\/]/iu.test(value)) {
    return `//${value.slice(8)}`;
  }
  if (/^(?:\\\\\?\\|\/\/\?\/)/u.test(value)) {
    return value.slice(4);
  }
  return value;
}

/**
 * Normalizes POSIX and Windows workspace paths (including Win32 `\\?\`
 * extended-length prefixes) for exact cross-platform comparison.
 */
export function normalizeWorkspacePath(raw: string): string {
  let normalized = stripWinExtendedPrefix(raw.trim()).replaceAll("\\", "/");
  if (/^[A-Za-z]:$/u.test(normalized)) {
    return `${normalized.toLowerCase()}/`;
  }
  if (/^[A-Za-z]:\//u.test(normalized)) {
    normalized = normalized.toLowerCase();
    return normalized.length > 3 ? normalized.replace(/\/+$/u, "") : normalized;
  }
  return normalized.length > 1 ? normalized.replace(/\/+$/u, "") : normalized;
}

export function sameWorkspacePath(a: string, b: string): boolean {
  return normalizeWorkspacePath(a) === normalizeWorkspacePath(b);
}

/** Converts a `file://` workspace URI from Antigravity into a normalized path. */
export function fileUriToWorkspacePath(uri: string): string | null {
  if (!uri.toLowerCase().startsWith("file://")) return null;
  try {
    const parsed = new URL(uri);
    const decoded = decodeURIComponent(parsed.pathname);
    if (
      parsed.hostname !== "" &&
      parsed.hostname.toLowerCase() !== "localhost"
    ) {
      return normalizeWorkspacePath(`//${parsed.hostname}${decoded}`);
    }
    const localPath = /^\/[A-Za-z]:(?:\/|$)/u.test(decoded)
      ? decoded.slice(1)
      : decoded;
    return normalizeWorkspacePath(localPath);
  } catch {
    return null;
  }
}

/**
 * Parses Go/SQLite timestamps such as `2026-12-20 23:13:13.1817005+00:00`.
 * Normalizing the space separator to `T` ensures Go's zero time
 * (`0001-01-01 00:00:00+00:00`) parses negative instead of year 2001.
 */
export function parseAgyTimestampMs(raw: string): number | null {
  const ms = Date.parse(raw.trim().replace(" ", "T"));
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

type AgySummaryRow = {
  readonly conversation_id: string;
  readonly workspace_uris: string;
  readonly last_modified_time: string;
  readonly last_user_input_time: string;
};

const StringArraySchema = z.array(z.string());

function urisMatchWorkspace(rawUris: string, targetPath: string): boolean {
  try {
    const parsed = StringArraySchema.safeParse(JSON.parse(rawUris));
    if (!parsed.success) return false;
    return parsed.data.some(
      (uri) => fileUriToWorkspacePath(uri) === targetPath,
    );
  } catch {
    return false;
  }
}

function readAgySummaryRows(file: string): AgySummaryRow[] {
  const db = new Database(file, { readonly: true });
  try {
    return db
      .query<AgySummaryRow, []>(
        "SELECT conversation_id, workspace_uris, last_modified_time, last_user_input_time FROM conversation_summaries WHERE parent_conversation_id = '' AND nesting_depth = 0 AND workspace_uris != ''",
      )
      .all();
  } finally {
    db.close(true);
  }
}

function matchingAgyRowId(
  row: AgySummaryRow,
  targetPath: string,
  startedAtMs: number,
): string | null {
  const id = validSessionId(row.conversation_id);
  if (id === null) return null;
  const userMs = parseAgyTimestampMs(row.last_user_input_time);
  if (userMs === null) return null;
  const modMs = parseAgyTimestampMs(row.last_modified_time);
  if (Math.max(userMs, modMs ?? 0) < startedAtMs) return null;
  return urisMatchWorkspace(row.workspace_uris, targetPath) ? id : null;
}

/**
 * Antigravity updates `~/.gemini/antigravity-cli/conversation_summaries.db`
 * immediately for `-i` prompt launches and `/resume` turns (unlike
 * `history.jsonl`, which skips initial `-i` prompts). Only root conversations
 * with real user input active in `cwd` since `startedAtMs` are candidates.
 */
export function claimAgySummarySessions(
  home: string,
  cwd: string,
  startedAtMs: number,
): SessionClaim {
  const file = path.join(
    home,
    ".gemini",
    "antigravity-cli",
    "conversation_summaries.db",
  );
  let rows: AgySummaryRow[];
  try {
    rows = readAgySummaryRows(file);
  } catch {
    // Database missing, locked, or older schema; caller falls back to history.jsonl.
    return "none";
  }
  const target = normalizeWorkspacePath(cwd);
  const matched = rows.flatMap((row) => {
    const id = matchingAgyRowId(row, target, startedAtMs);
    return id === null ? [] : [id];
  });
  return claimSession(matched);
}
