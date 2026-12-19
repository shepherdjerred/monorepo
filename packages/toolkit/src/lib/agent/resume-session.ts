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

type SessionClaim = "none" | "ambiguous" | { readonly sessionId: string };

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
 * Claude and Cursor keep the launch line's `--resume` id until a hook record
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
