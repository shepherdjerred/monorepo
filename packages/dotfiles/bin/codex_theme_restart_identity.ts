// Keep this filename for existing Codex hook approvals and the state path for
// Toolkit's agent reporter. This hook only records the foreground conversation.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

const terminalId = /^t[a-z0-9]+$/;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

function object(value: unknown): Map<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("Expected a JSON object");
  return new Map<string, unknown>(Object.entries(value));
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
    object(snapshot.get("foreground")).get("pid") !== pid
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
  await recordIdentity({
    directory: path.join(
      homedir(),
      ".local/state/codex-theme-restart/identities",
    ),
    terminal,
    pid,
    start,
    snapshot: JSON.parse(output),
    event,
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
