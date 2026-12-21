// Keep this filename for existing Codex hook approvals and the state path for
// Toolkit's agent reporter. This hook only records the foreground conversation.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const terminalId = /^t[a-z0-9]+$/;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const MAX_ANCESTOR_HOPS = 32;

export type ProcessRow = {
  readonly pid: number;
  readonly ppid: number;
  readonly pgid: number;
};

function object(value: unknown): Map<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("Expected a JSON object");
  return new Map<string, unknown>(Object.entries(value));
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

export function parseProcessTree(output: string): Map<number, ProcessRow> {
  const rows = new Map<number, ProcessRow>();
  for (const line of output.split(/\r?\n/u)) {
    const parts = line.trim().split(/\s+/u);
    if (parts.length !== 3) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    const pgid = Number(parts[2]);
    if (
      Number.isSafeInteger(pid) &&
      pid > 0 &&
      Number.isSafeInteger(ppid) &&
      ppid >= 0 &&
      Number.isSafeInteger(pgid) &&
      pgid >= 0
    ) {
      rows.set(pid, { pid, ppid, pgid });
    }
  }
  return rows;
}

async function readProcessTree(): Promise<Map<number, ProcessRow>> {
  const child = Bun.spawn(["/bin/ps", "-eo", "pid=,ppid=,pgid="], {
    stdout: "pipe",
    stderr: "ignore",
    timeout: 1500,
    windowsHide: true,
  });
  const [text, code] = await Promise.all([child.stdout.text(), child.exited]);
  return code === 0 ? parseProcessTree(text) : new Map();
}

function isDescendantOf(
  pid: number,
  roots: ReadonlySet<number>,
  tree: ReadonlyMap<number, ProcessRow>,
): boolean {
  const seen = new Set<number>();
  let cursor = pid;
  for (let hop = 0; hop <= MAX_ANCESTOR_HOPS; hop += 1) {
    if (roots.has(cursor)) return true;
    if (cursor <= 1 || seen.has(cursor)) return false;
    seen.add(cursor);
    const parent = tree.get(cursor)?.ppid;
    if (parent === undefined || parent === cursor || parent <= 0) return false;
    cursor = parent;
  }
  return false;
}

function sharesRootPgid(
  pid: number,
  roots: ReadonlySet<number>,
  tree: ReadonlyMap<number, ProcessRow>,
): boolean {
  const target = tree.get(pid);
  if (target === undefined || target.pgid <= 0) return false;
  for (const root of roots) {
    if (tree.get(root)?.pgid === target.pgid) return true;
  }
  return false;
}

function matchesTerminalProcess(
  pid: number,
  snapshot: Map<string, unknown>,
  processTree: ReadonlyMap<number, ProcessRow> | undefined,
): boolean {
  const fgRaw = snapshot.get("foreground");
  const fgPid =
    fgRaw !== undefined && fgRaw !== null
      ? positiveInt(object(fgRaw).get("pid"))
      : undefined;
  if (fgPid === pid) return true;
  if (processTree === undefined || !processTree.has(pid)) return false;
  const roots = new Set<number>();
  if (fgPid !== undefined) roots.add(fgPid);
  const terminalPid = positiveInt(snapshot.get("pid"));
  if (terminalPid !== undefined) roots.add(terminalPid);
  if (roots.size === 0) return false;
  return (
    isDescendantOf(pid, roots, processTree) ||
    sharesRootPgid(pid, roots, processTree)
  );
}

async function processStart(pid: number): Promise<string | undefined> {
  const child = Bun.spawn(["/bin/ps", "-p", String(pid), "-o", "lstart="], {
    stdout: "pipe",
    stderr: "ignore",
    timeout: 1500,
    windowsHide: true,
  });
  const [text, code] = await Promise.all([child.stdout.text(), child.exited]);
  return code === 0 && text.trim() !== "" ? text.trim() : undefined;
}

async function readIdentity(
  file: string,
): Promise<Map<string, unknown> | undefined> {
  try {
    return object(JSON.parse(await readFile(file, "utf8")));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return undefined;
    throw error;
  }
}

export async function recordIdentity(input: {
  directory: string;
  terminal: string;
  pid: number;
  start: string;
  snapshot: unknown;
  event: unknown;
  processTree?: ReadonlyMap<number, ProcessRow> | undefined;
}): Promise<void> {
  const { directory, terminal, pid, start } = input;
  if (!terminalId.test(terminal))
    throw new Error("Invalid local Herdr terminal address");
  const snapshot = object(input.snapshot);
  const created = snapshot.get("created_ms");
  if (
    typeof created !== "number" ||
    !Number.isSafeInteger(created) ||
    created < 0
  )
    throw new Error("Invalid terminal creation time");
  if (
    snapshot.get("address") !== terminal ||
    !matchesTerminalProcess(pid, snapshot, input.processTree)
  )
    return;

  const event = object(input.event);
  const name = event.get("hook_event_name");
  const thread = event.get("session_id");
  const transcript = event.get("transcript_path");
  if (
    typeof thread !== "string" ||
    (name !== "SessionStart" && name !== "UserPromptSubmit") ||
    (transcript !== null && typeof transcript !== "string") ||
    !uuid.test(thread)
  )
    throw new Error("Unrecognized Codex session hook payload");

  const file = path.join(directory, `${terminal}.json`);
  if (name === "UserPromptSubmit") {
    // An older thread can still complete asynchronously after switching away.
    // Only SessionStart may change the identity of the foreground session.
    const current = await readIdentity(file);
    if (
      current === undefined ||
      typeof transcript !== "string" ||
      current.get("pid") !== pid ||
      current.get("created") !== created ||
      current.get("start") !== start ||
      current.get("thread") !== thread
    )
      return;
  }
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(
    temporary,
    JSON.stringify({ pid, created, start, thread, transcript }),
    { mode: 0o600 },
  );
  await rename(temporary, file);
}

async function recordHook(): Promise<void> {
  const terminal = Bun.env["HC_TERMINAL_ID"];
  const pid = Number(Bun.env["HERDR_CODEX_PID"]);
  if (
    terminal === undefined ||
    pid <= 0 ||
    !terminalId.test(terminal) ||
    !Number.isSafeInteger(pid)
  )
    return;
  const event: unknown = JSON.parse(await Bun.stdin.text());
  const child = Bun.spawn(
    [path.join(homedir(), ".local/bin/hc"), "get", terminal, "--json"],
    {
      stdout: "pipe",
      stderr: "ignore",
      timeout: 1500,
      windowsHide: true,
    },
  );
  const [output, code] = await Promise.all([child.stdout.text(), child.exited]);
  if (code !== 0) throw new Error("Could not inspect the Herdr terminal");
  const start = await processStart(pid);
  if (start === undefined) return;
  const snapshot: unknown = JSON.parse(output);
  const snapshotMap = object(snapshot);
  const fgRaw = snapshotMap.get("foreground");
  const directMatch =
    fgRaw !== undefined &&
    fgRaw !== null &&
    positiveInt(object(fgRaw).get("pid")) === pid;
  const processTree = directMatch ? undefined : await readProcessTree();
  await recordIdentity({
    directory: path.join(
      homedir(),
      ".local/state/codex-theme-restart/identities",
    ),
    terminal,
    pid,
    start,
    snapshot,
    event,
    processTree,
  });
}

if (import.meta.main) {
  try {
    await recordHook();
  } catch {
    console.error("Herdr Codex identity hook could not record this session.");
    process.exitCode = 1;
  }
}
