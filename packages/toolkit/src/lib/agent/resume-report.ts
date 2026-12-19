import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { Database } from "bun:sqlite";
import { z } from "zod";
import { resumeArgv, validSessionId } from "./resume-command.ts";
import {
  defaultAgentReporterPaths,
  LocalSessionRecordSchema,
  sanitizeStateFileKey,
} from "./state.ts";

/**
 * herdr-core relaunches a program after a reboot or core loss only when the
 * program registered a resume command through a signed OSC 7577 report. This
 * module builds that report for a coding agent's current conversation and
 * keeps it fresh for as long as the agent runs.
 *
 * Protocol (herdr-core `resume/protocol.rs`):
 *   ESC ] 7577 ; pid=P:time=T:argv=b64,b64:cwd=b64:mac=hex ESC \
 * where mac = sha256(body + ":" + $OSC7577_TOKEN) over everything before
 * `:mac=`. `pid` may be any live same-user descendant of the terminal's root.
 */

const ESC = "\u{1B}";
const MAX_FRAME_BYTES = 8192;
const MAX_ARGV_ITEMS = 64;

export type ResumeFrameInput = {
  readonly pid: number;
  /** Unix seconds; hc rejects reports more than 60 s from its own clock. */
  readonly time: number;
  readonly argv: readonly string[];
  readonly cwd?: string;
  readonly token: string;
};

function hasControlCharacter(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0x7f || code < 0x20) return true;
  }
  return false;
}

function base64(value: string): string {
  return Buffer.from(value, "utf8").toString("base64");
}

function assertPositiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer`);
  }
}

function assertResumeFrameInput(input: ResumeFrameInput): void {
  assertPositiveInteger(input.pid, "pid");
  assertPositiveInteger(input.time, "time");
  if (input.token.length === 0) throw new Error("token must not be empty");
  if (input.argv.length === 0 || input.argv.length > MAX_ARGV_ITEMS) {
    throw new Error(`argv needs between 1 and ${String(MAX_ARGV_ITEMS)} items`);
  }
  for (const item of input.argv) {
    if (hasControlCharacter(item)) {
      throw new Error("argv items must not contain control characters");
    }
  }
  const program = input.argv[0] ?? "";
  if (program.startsWith("-")) throw new Error("argv[0] must not start with -");
  if (!path.isAbsolute(program) && program.includes("/")) {
    throw new Error("argv[0] must be an absolute path or a bare name");
  }
  if (input.cwd !== undefined && !path.isAbsolute(input.cwd)) {
    throw new Error("cwd must be absolute");
  }
}

/** Builds the full escape sequence, including the introducer and terminator. */
export function encodeResumeFrame(input: ResumeFrameInput): string {
  assertResumeFrameInput(input);
  const fields = [
    `pid=${String(input.pid)}`,
    `time=${String(input.time)}`,
    `argv=${input.argv.map((item) => base64(item)).join(",")}`,
  ];
  if (input.cwd !== undefined) fields.push(`cwd=${base64(input.cwd)}`);
  const body = fields.join(":");
  const mac = createHash("sha256")
    .update(`${body}:${input.token}`)
    .digest("hex");
  const frame = `${ESC}]7577;${body}:mac=${mac}${ESC}\\`;
  if (Buffer.byteLength(frame) > MAX_FRAME_BYTES) {
    throw new Error("resume frame exceeds 8192 bytes");
  }
  return frame;
}

const NON_INTERACTIVE_COMMANDS = new Set([
  "exec",
  "review",
  "login",
  "logout",
  "update",
  "mcp",
  "app-server",
  "doctor",
  "config",
  "completion",
  "version",
]);
const NON_INTERACTIVE_FLAGS = new Set([
  "-p",
  "--print",
  "-h",
  "--help",
  "-v",
  "-V",
  "--version",
]);

/** One-shot or administrative launches have no conversation worth resuming. */
export function isInteractiveLaunch(args: readonly string[]): boolean {
  const first = args[0];
  if (first !== undefined && NON_INTERACTIVE_COMMANDS.has(first)) return false;
  return !args.some((arg) => NON_INTERACTIVE_FLAGS.has(arg));
}

export type ResolveContext = {
  readonly home: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** When this reporter, and so the agent, started. */
  readonly startedAtMs: number;
  /** A conversation named on the launch line (`--resume <id>`), if any. */
  readonly explicitId: string | null;
  /**
   * The agent process. Current Grok lists that pid in
   * `~/.grok/active_sessions.json`.
   */
  readonly pid?: number;
};

/** The conversation id a launch line names, e.g. `--resume <id>` or `resume <id>`. */
export function explicitSessionId(
  wrapperName: string,
  args: readonly string[],
): string | null {
  if (wrapperName === "codex" || wrapperName === "muse") {
    // The wrapper puts default flags (`--no-daemon -c …`) before the verb.
    const verb = args.indexOf("resume");
    return verb === -1 ? null : validSessionId(args[verb + 1]);
  }
  for (const [index, arg] of args.entries()) {
    if (arg === "--resume" || arg === "-r")
      return validSessionId(args[index + 1]);
    if (arg.startsWith("--resume="))
      return validSessionId(arg.slice("--resume=".length));
  }
  return null;
}

/**
 * Two agents can share a cwd, so "the newest conversation here" may belong to
 * the other one, and resuming it would open someone else's chat. A store-based
 * harness therefore claims a conversation only when it is the single one
 * created since this agent started, or when the launch line named it. With
 * several candidates it reports nothing and the last report stands.
 */
export function chooseOwnSession(
  createdSinceStart: readonly string[],
  ctx: ResolveContext,
): string | null {
  const unique = [...new Set(createdSinceStart)];
  return unique.length === 1 ? (unique[0] ?? null) : ctx.explicitId;
}

type IdentityClaim = "none" | "ambiguous" | { readonly sessionId: string };

function claimSession(ids: readonly string[]): IdentityClaim {
  const unique = [...new Set(ids)];
  const sessionId = unique[0];
  if (sessionId !== undefined && unique.length === 1) return { sessionId };
  return unique.length === 0 ? "none" : "ambiguous";
}

/**
 * Claude Code, Cursor, and Codex publish the foreground conversation in
 * `<terminal>.json` (`identity-hook --local-only`) and in
 * `identity-<harness>-<session>.json` (the hook macOS runs). The terminal
 * file matches on `AGENT_LAUNCH_ID`. An identity file must also name this
 * terminal. Several sessions for one launch are not a guess.
 */
export async function resolveFromIdentityRecord(
  ctx: ResolveContext,
): Promise<string | null> {
  const claimed = await claimIdentityRecord(ctx);
  return typeof claimed === "object" ? claimed.sessionId : null;
}

async function claimIdentityRecord(
  ctx: ResolveContext,
): Promise<IdentityClaim> {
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
  const terminalFile = path.join(
    sessionsDir,
    `${sanitizeStateFileKey(terminal)}.json`,
  );
  try {
    const parsed = LocalSessionRecordSchema.safeParse(
      JSON.parse(await Bun.file(terminalFile).text()),
    );
    // A record left by an earlier launch in this terminal must not be reported.
    if (parsed.success && parsed.data.launchId === launchId) {
      return { sessionId: parsed.data.sessionId };
    }
  } catch {
    // The local-only hook has not run yet.
  }
  let names: string[];
  try {
    names = await readdir(sessionsDir);
  } catch {
    return "none";
  }
  const matched: string[] = [];
  for (const name of names) {
    if (!name.startsWith("identity-") || !name.endsWith(".json")) continue;
    try {
      const parsed = LocalSessionRecordSchema.safeParse(
        JSON.parse(await Bun.file(path.join(sessionsDir, name)).text()),
      );
      if (
        !parsed.success ||
        parsed.data.hcTerminal !== terminal ||
        parsed.data.launchId !== launchId
      ) {
        continue;
      }
      matched.push(parsed.data.sessionId);
    } catch {
      // A partial write is skipped.
    }
  }
  return claimSession(matched);
}

/**
 * Claude and Cursor keep the launch line's `--resume` id until a hook record
 * for this process exists. A later record replaces it, including after
 * `/resume` or `/new`. Several records for one launch stay unreported.
 */
async function resolveHookedAgent(ctx: ResolveContext): Promise<string | null> {
  const claimed = await claimIdentityRecord(ctx);
  if (claimed === "ambiguous") return null;
  if (claimed !== "none") return claimed.sessionId;
  return ctx.explicitId;
}

const AgyHistoryLineSchema = z.object({
  workspace: z.string(),
  conversationId: z.string(),
  timestamp: z.number(),
});

/**
 * Antigravity appends one history line per prompt, with the workspace and
 * conversation. A conversation's first line dates its creation.
 */
export async function resolveAgy(ctx: ResolveContext): Promise<string | null> {
  const file = path.join(
    ctx.home,
    ".gemini",
    "antigravity-cli",
    "history.jsonl",
  );
  let text = "";
  try {
    text = await Bun.file(file).text();
  } catch {
    // No history yet.
  }
  const firstSeen = new Map<string, number>();
  for (const line of text.split("\n")) {
    if (!line.includes(ctx.cwd)) continue;
    try {
      const parsed = AgyHistoryLineSchema.safeParse(JSON.parse(line));
      if (!parsed.success || parsed.data.workspace !== ctx.cwd) continue;
      const { conversationId, timestamp } = parsed.data;
      firstSeen.set(
        conversationId,
        Math.min(firstSeen.get(conversationId) ?? timestamp, timestamp),
      );
    } catch {
      // A partial trailing line is skipped.
    }
  }
  const created = [...firstSeen]
    .filter(([, timestamp]) => timestamp >= ctx.startedAtMs)
    .map(([conversationId]) => conversationId);
  return chooseOwnSession(created, ctx);
}

const GrokSummarySchema = z.looseObject({
  info: z.looseObject({ id: z.string() }),
  agent_id: z.string().optional(),
  created_at: z.string().optional(),
});

const GrokActiveSessionSchema = z.looseObject({
  session_id: z.string(),
  pid: z.number(),
});

/**
 * Current Grok writes `~/.grok/active_sessions.json` with this process's pid.
 * One entry is the live conversation, including after a new chat. Several
 * entries for the same pid are not a guess. No entry leaves the older
 * `summary.json` rule in place.
 */
async function claimGrokPid(
  ctx: ResolveContext,
): Promise<string | null | undefined> {
  if (ctx.pid === undefined || !Number.isInteger(ctx.pid) || ctx.pid <= 0) {
    return undefined;
  }
  const file = path.join(ctx.home, ".grok", "active_sessions.json");
  let json: unknown;
  try {
    json = JSON.parse(await Bun.file(file).text());
  } catch {
    return undefined;
  }
  const parsed = z.array(GrokActiveSessionSchema).safeParse(json);
  if (!parsed.success) return undefined;
  const ids: string[] = [];
  for (const row of parsed.data) {
    if (row.pid !== ctx.pid) continue;
    const sessionId = validSessionId(row.session_id);
    if (sessionId !== null) ids.push(sessionId);
  }
  const claimed = claimSession(ids);
  if (claimed === "none") return undefined;
  return claimed === "ambiguous" ? null : claimed.sessionId;
}

/**
 * Grok stores every session, including subagents, under the URL-encoded
 * workspace. A subagent's `agent_id` is its own session id; the root
 * conversation has a separate `ag1.` agent id. Current builds are claimed by
 * pid first; this summary scan covers builds that still write `summary.json`.
 */
export async function resolveGrok(ctx: ResolveContext): Promise<string | null> {
  const active = await claimGrokPid(ctx);
  if (active !== undefined) return active;
  const dir = path.join(
    ctx.home,
    ".grok",
    "sessions",
    encodeURIComponent(ctx.cwd),
  );
  let names: string[] = [];
  try {
    names = await readdir(dir);
  } catch {
    // No sessions in this workspace yet.
  }
  const created: string[] = [];
  for (const name of names) {
    try {
      const parsed = GrokSummarySchema.safeParse(
        JSON.parse(await Bun.file(path.join(dir, name, "summary.json")).text()),
      );
      if (!parsed.success) continue;
      const { info, agent_id: agentId, created_at: createdAt } = parsed.data;
      if (createdAt === undefined || agentId === info.id) continue;
      if (Date.parse(createdAt) >= ctx.startedAtMs) created.push(info.id);
    } catch {
      // A session directory without a readable summary is skipped.
    }
  }
  return chooseOwnSession(created, ctx);
}

/** Muse indexes sessions in SQLite; only root conversations are resumable. */
export function resolveMuse(ctx: ResolveContext): Promise<string | null> {
  const file = path.join(
    ctx.home,
    ".local",
    "share",
    "muse",
    "session-index.db",
  );
  let created: string[] = [];
  try {
    const db = new Database(file, { readonly: true });
    try {
      created = db
        .query<{ session_id: string }, [string, number]>(
          "SELECT session_id FROM sessions WHERE workspace_root = ? AND msp_kind = 'root' AND created_at_us >= ?",
        )
        .all(ctx.cwd, ctx.startedAtMs * 1000)
        .map((row) => row.session_id);
    } finally {
      db.close();
    }
  } catch {
    // No index yet.
  }
  return Promise.resolve(chooseOwnSession(created, ctx));
}

/**
 * Codex records every thread and its working directory in SQLite; only root
 * (`cli`) threads are resumable. The identity hook is not installed on every
 * machine, so its record is used when present and the thread table otherwise.
 */
export async function resolveCodex(
  ctx: ResolveContext,
): Promise<string | null> {
  const fromHook = await resolveFromIdentityRecord(ctx);
  if (fromHook !== null) return fromHook;
  let created: string[] = [];
  try {
    const db = new Database(path.join(ctx.home, ".codex", "state_5.sqlite"), {
      readonly: true,
    });
    try {
      created = db
        .query<{ id: string }, [string, number]>(
          "SELECT id FROM threads WHERE cwd = ? AND source = 'cli' AND archived = 0 AND created_at_ms >= ?",
        )
        .all(ctx.cwd, ctx.startedAtMs)
        .map((row) => row.id);
    } finally {
      db.close();
    }
  } catch {
    // No thread database yet.
  }
  return chooseOwnSession(created, ctx);
}

export function resolveSession(
  wrapperName: string,
  ctx: ResolveContext,
): Promise<string | null> {
  switch (wrapperName) {
    case "claude":
    case "cursor-agent":
      return resolveHookedAgent(ctx);
    case "codex":
      return resolveCodex(ctx);
    case "agy":
      return resolveAgy(ctx);
    case "grok":
      return resolveGrok(ctx);
    case "muse":
      return resolveMuse(ctx);
    default:
      return Promise.resolve(null);
  }
}

export type ResumeReportDeps = {
  readonly nowMs: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly isAlive: (pid: number) => boolean;
  readonly resolve: () => Promise<string | null>;
  readonly emit: (frame: string) => Promise<void>;
  readonly log: (message: string) => Promise<void>;
};

export type ResumeReportOptions = {
  readonly pid: number;
  readonly wrapperName: string;
  readonly home: string;
  readonly cwd: string;
  readonly token: string;
  readonly pollMs: number;
  readonly windows?: { readonly safeMode: boolean };
  /** Re-send an unchanged record this often, in case hc missed an update. */
  readonly refreshMs: number;
};

type ReportState = {
  lastId: string | null;
  lastEmitMs: number;
  lastError: string | null;
};

async function reportOnce(
  options: ResumeReportOptions,
  deps: ResumeReportDeps,
  state: ReportState,
): Promise<void> {
  const sessionId = await deps.resolve();
  if (sessionId === null) return;
  const argv = resumeArgv(
    options.wrapperName,
    sessionId,
    options.home,
    options.windows,
  );
  if (argv === null) return;
  const now = deps.nowMs();
  if (
    sessionId === state.lastId &&
    now - state.lastEmitMs < options.refreshMs
  ) {
    return;
  }
  try {
    await deps.emit(
      encodeResumeFrame({
        pid: options.pid,
        time: Math.floor(now / 1000),
        argv,
        cwd: options.cwd,
        token: options.token,
      }),
    );
  } catch (error) {
    // A persistent failure (no controlling terminal) is logged once, not per poll.
    const message = `failed to report: ${error instanceof Error ? error.message : String(error)}`;
    if (message !== state.lastError) await deps.log(message);
    state.lastError = message;
    return;
  }
  state.lastError = null;
  if (sessionId !== state.lastId) {
    await deps.log(`reported ${options.wrapperName} ${sessionId}`);
  }
  state.lastId = sessionId;
  state.lastEmitMs = now;
}

/**
 * Reports the agent's current conversation when it first resolves and whenever
 * it changes (`/new`, `/resume`), then periodically, until the agent exits.
 */
export async function runResumeReportLoop(
  options: ResumeReportOptions,
  deps: ResumeReportDeps,
): Promise<void> {
  const state: ReportState = {
    lastId: null,
    lastEmitMs: Number.NEGATIVE_INFINITY,
    lastError: null,
  };
  while (deps.isAlive(options.pid)) {
    await reportOnce(options, deps, state);
    await deps.sleep(options.pollMs);
  }
}

/**
 * Writes to the controlling terminal, which is the Herdr PTY the agent runs
 * in, so hc sees the report. One `Bun.write` is one write(2) of the whole
 * frame. (`Bun.file("/dev/tty").writer()` fails with EINVAL from kqueue.)
 */
export async function writeToTerminal(frame: string): Promise<void> {
  if (process.platform === "win32") {
    await Bun.write(Bun.stdout, frame);
    return;
  }
  await Bun.write("/dev/tty", frame);
}
