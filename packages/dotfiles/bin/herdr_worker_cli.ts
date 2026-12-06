// Shared CLI entrypoint and JSONL event helpers for detached Herdr workers
// (`herdr-new-worktree` and `herdr-takeover`).
import { appendFile, mkdir, readFile } from "node:fs/promises";
import { homedir, userInfo } from "node:os";
import path from "node:path";

export type WorkerOutcomeRecord = {
  ok: boolean;
  ms: number;
  error: string | null;
};

export function describeWorkerError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function printRecentWorkerEvents(
  eventsPath: string,
  isOkLine: (parsed: unknown) => boolean,
): Promise<number> {
  let contents: string;
  try {
    contents = await readFile(eventsPath, "utf8");
  } catch {
    console.log(`No runs recorded in ${eventsPath}.`);
    return 0;
  }
  let lastOk = true;
  for (const line of contents.split("\n").filter(Boolean).slice(-10)) {
    lastOk = isOkLine(JSON.parse(line));
    console.log(line);
  }
  return lastOk ? 0 : 1;
}

export async function recordWorkerEvent(
  eventsPath: string,
  event: WorkerOutcomeRecord,
  startedMs: number,
): Promise<void> {
  event.ms = Date.now() - startedMs;
  try {
    await mkdir(path.dirname(eventsPath), { recursive: true, mode: 0o700 });
    await appendFile(eventsPath, `${JSON.stringify(event)}\n`, { mode: 0o600 });
  } catch (error) {
    event.ok = false;
    const writeFailure = `events.jsonl not written: ${describeWorkerError(error)}`;
    event.error =
      event.error === null ? writeFailure : `${event.error}; ${writeFailure}`;
  }
}

export type WorkerCliConfig = {
  readonly argv: readonly string[];
  readonly binaryName: string;
  readonly dialogLabel: string;
  readonly requestVariable: string;
  readonly eventsPath: string;
  readonly onStatus: () => Promise<number>;
  readonly onRun: (requestJson: string) => Promise<number>;
};

export async function dispatchWorkerCli(
  config: WorkerCliConfig,
): Promise<number> {
  const [first] = config.argv;
  if (first === "--status" && config.argv.length === 1) {
    return config.onStatus();
  }
  const envPayload =
    first === "--request-env" && config.argv.length === 1
      ? Bun.env[config.requestVariable]
      : undefined;
  if (envPayload !== undefined) {
    return config.onRun(envPayload);
  }
  if (
    first === undefined ||
    first === "--help" ||
    first === "--request-env" ||
    config.argv.length !== 1
  ) {
    console.error(
      `Usage: ${config.binaryName} '<request json>' | --request-env | --status\nStarted by the Herdr ${config.dialogLabel} dialog (--request-env reads ${config.requestVariable}); results go to ${config.eventsPath}`,
    );
    return 2;
  }
  return config.onRun(first);
}

function sanitizeSegment(segment: string): string {
  return segment.trim().replaceAll(/[^\w.-]/g, "_");
}

export function firstErrorLine(text: string, fallback: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  return line === "" ? fallback : line;
}

export function errnoCode(error: unknown): string | null {
  if (typeof error !== "object" || error === null || !("code" in error)) {
    return null;
  }
  return typeof error.code === "string" ? error.code : null;
}

async function readWindowsDpapiSecret(service: string): Promise<string | null> {
  const localAppData = Bun.env["LOCALAPPDATA"];
  const base =
    localAppData === undefined || localAppData === ""
      ? path.join(homedir(), "AppData", "Local")
      : localAppData;
  const envUser = Bun.env["USERNAME"];
  const account =
    envUser === undefined || envUser === "" ? userInfo().username : envUser;
  const filePath = path.join(
    base,
    "toolkit",
    "secrets",
    sanitizeSegment(service),
    `${sanitizeSegment(account)}.dpapi`,
  );
  let rawEncoded: string;
  try {
    rawEncoded = await readFile(filePath, "utf8");
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return null;
    throw error;
  }
  const encoded = rawEncoded.trim();
  if (encoded === "") return null;
  const script =
    "Add-Type -AssemblyName System.Security; " +
    "$utf8 = [System.Text.UTF8Encoding]::new($false); " +
    "[Console]::InputEncoding = $utf8; [Console]::OutputEncoding = $utf8; " +
    "$raw = [Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); " +
    "$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($raw, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser); " +
    "[Console]::Out.Write($utf8.GetString($dec))";
  const child = Bun.spawn(
    [
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      script,
    ],
    {
      stdin: new TextEncoder().encode(encoded),
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) {
    throw new Error(
      `Windows DPAPI: ${firstErrorLine(stderr, "failed to decrypt workstation secret")}`,
    );
  }
  const value = stdout.trim();
  return value === "" ? null : value;
}

/**
 * Reads a secret previously enrolled with `scripts/onepassword/enroll-workstation-secret.*`.
 * Returns `null` when the secret is not enrolled on this machine.
 */
export async function readWorkstationSecret(
  service: string,
): Promise<string | null> {
  if (process.platform === "win32") return readWindowsDpapiSecret(service);
  if (process.platform === "darwin") {
    const child = Bun.spawn(
      ["security", "find-generic-password", "-s", service, "-w"],
      { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code === 44) return null;
    if (code !== 0) {
      throw new Error(
        `Keychain: ${firstErrorLine(stderr, "security failed")}`,
      );
    }
    const value = stdout.trim();
    return value === "" ? null : value;
  }
  return null;
}
