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
      windowsHide: true,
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
      { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code === 44) return null;
    if (code !== 0) {
      throw new Error(`Keychain: ${firstErrorLine(stderr, "security failed")}`);
    }
    const value = stdout.trim();
    return value === "" ? null : value;
  }
  return null;
}

export type CapturedProcess = {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
};

export async function captureWorkerCommand(
  argv: string[],
  env?: Record<string, string>,
): Promise<CapturedProcess> {
  try {
    const child = Bun.spawn(argv, {
      ...(env === undefined ? {} : { env: { ...Bun.env, ...env } }),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    });
    const [code, stdout, stderr] = await Promise.all([
      child.exited,
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
    ]);
    return { code, stdout, stderr };
  } catch (error) {
    return { code: 1, stdout: "", stderr: describeWorkerError(error) };
  }
}

// A machine's core runs at most 16 `hc exec` at once and refuses more with
// `{"error":{"kind":"unavailable","message":"16 execs are running already",
// "hint":"try again when one is done"}}`. Herdr windows' git polling fills
// those slots in bursts (a remote repo re-check runs a dozen at once), so a
// worker's single exec must wait for a slot instead of failing the run.
export function hcExecBusy(result: CapturedProcess): boolean {
  if (result.code === 0) return false;
  const line = result.stderr.trim().split("\n")[0] ?? "";
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return false;
  }
  if (typeof parsed !== "object" || parsed === null || !("error" in parsed))
    return false;
  const { error } = parsed;
  if (typeof error !== "object" || error === null) return false;
  if (!("kind" in error) || error.kind !== "unavailable") return false;
  return (
    "message" in error &&
    typeof error.message === "string" &&
    /\bexecs? (?:are|is) running\b/.test(error.message)
  );
}

export type HcExecRetryOptions = {
  /** Give up and return the last refusal after this long. */
  readonly deadlineMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => number;
};

/** Re-run `attempt` while the target core reports every exec slot taken. */
export async function retryWhileHcExecBusy(
  attempt: () => Promise<CapturedProcess>,
  options: HcExecRetryOptions = {},
): Promise<CapturedProcess> {
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));
  const deadline = now() + (options.deadlineMs ?? 90_000);
  let delay = 250;
  for (;;) {
    const result = await attempt();
    if (!hcExecBusy(result) || now() + delay > deadline) return result;
    await sleep(delay);
    delay = Math.min(delay * 2, 2000);
  }
}

/** `hc exec` that waits for a free exec slot on the target core. */
export function captureHcExec(argv: string[]): Promise<CapturedProcess> {
  return retryWhileHcExecBusy(() => captureWorkerCommand(argv));
}

// A Windows toast, sent as Windows PowerShell (pwsh has no WinRT projection).
// Title and body travel as variables, so no text is parsed as script.
const windowsToast = [
  "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null",
  "$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)",
  "$text = $xml.GetElementsByTagName('text')",
  "$text.Item(0).AppendChild($xml.CreateTextNode($env:TOAST_TITLE)) > $null",
  "$text.Item(1).AppendChild($xml.CreateTextNode($env:TOAST_BODY)) > $null",
  String.raw`[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe').Show([Windows.UI.Notifications.ToastNotification]::new($xml))`,
].join("; ");

export type WorkerReportOptions = {
  readonly ok: boolean;
  readonly error: string | null;
  readonly logTag: string;
  readonly summary: string;
  readonly failureTitle: string;
};

export async function reportWorkerOutcome(
  options: WorkerReportOptions,
): Promise<void> {
  const errText = options.error ?? "unknown error";
  // The dialog is gone, so a failure needs a notification of its own.
  if (process.platform === "win32") {
    if (!options.ok)
      await captureWorkerCommand(
        [
          "powershell.exe",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          windowsToast,
        ],
        { TOAST_TITLE: options.failureTitle, TOAST_BODY: errText },
      );
    return;
  }
  // Mirror to the unified log (`logger -t` alone isn't searchable there).
  const level = options.ok ? "user.notice" : "user.err";
  await captureWorkerCommand([
    "/usr/bin/logger",
    "-t",
    options.logTag,
    "-p",
    level,
    options.summary,
  ]);
  if (!options.ok && process.platform === "darwin") {
    const script =
      "on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run";
    await captureWorkerCommand([
      "/usr/bin/osascript",
      "-e",
      script,
      options.failureTitle,
      errText,
    ]);
  }
}

/** Errors from `herdr-app do space.new` that mean no Herdr GUI is reachable. */
export const HEADLESS_SPACE_ERROR =
  /no Herdr window|Connection refused|ENOENT|connect.*herdr-app\.sock/i;

function nonEmptyStrings(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return null;
    out.push(item);
  }
  return out;
}

/**
 * Build `hc run` arguments for headless agent launches when `herdr-app` has no
 * GUI window or socket. Returns null for non-agent spaces (`argv` absent).
 */
export function headlessSpaceArgs(
  args: Record<string, unknown>,
): string[] | null {
  const { folder, machine, name, argv, task } = args;
  if (typeof folder !== "string" || folder === "") return null;
  const command = nonEmptyStrings(argv);
  if (command === null) return null;
  return [
    "run",
    "--bg",
    "--json",
    "--no-parent",
    "--outlive-parent",
    "--cwd",
    folder,
    ...(typeof machine === "string" && machine !== "" ? ["--on", machine] : []),
    ...(typeof name === "string" && name !== ""
      ? ["--label", `agent.task=${name}`]
      : []),
    "--",
    ...command,
    ...(typeof task === "string" ? [task] : []),
  ];
}

export function fields(value: unknown, what: string): Map<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError(`${what} must be a JSON object.`);
  return new Map<string, unknown>(Object.entries(value));
}

/** Extract the terminal address from `hc run --bg --json` stdout. */
export function parseHcRunAddress(stdout: string): string {
  const address = fields(JSON.parse(stdout), "hc run output").get("address");
  if (typeof address !== "string" || address === "")
    throw new TypeError("hc run started the agent but returned no address.");
  return address;
}

export type NamingKeySources = {
  readonly service: string;
  readonly ref: string;
  /** Returns the enrolled secret, or null when not enrolled on this workstation. */
  readonly readStore: (service: string) => Promise<string | null>;
  /** Fallback reader (`op read <ref>`) when the OS store has no entry. */
  readonly readOnePassword: (ref: string) => Promise<string>;
};

/**
 * Read the OpenAI naming key from the OS workstation secret store first
 * (Windows DPAPI / macOS Keychain, zero prompts), falling back to `op read`
 * only when the workstation has not enrolled it yet.
 */
export async function resolveNamingKey(
  sources: NamingKeySources,
): Promise<string> {
  const enrolled = await sources.readStore(sources.service);
  if (enrolled !== null) {
    const trimmed = enrolled.trim();
    if (trimmed !== "") return trimmed;
  }
  const rawFallback = await sources.readOnePassword(sources.ref);
  const fallback = rawFallback.trim();
  if (fallback === "") throw new Error("1Password: empty naming key");
  return fallback;
}

export type WorktreeChoice = {
  readonly mode: string | null;
  readonly model: string | null;
  readonly effort: string | null;
};

const RETRY_ID_PATTERN = /^[\w-]{1,80}$/;

function optionalFieldText(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`Request ${field} must be a non-empty string.`);
  return value;
}

export function optionalWorktreeChoice(
  value: unknown,
): WorktreeChoice | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Request choice must be a JSON object.");
  const c = new Map<string, unknown>(Object.entries(value));
  return {
    mode: optionalFieldText(c.get("mode"), "choice.mode"),
    model: optionalFieldText(c.get("model"), "choice.model"),
    effort: optionalFieldText(c.get("effort"), "choice.effort"),
  };
}

export function optionalWorktreeRetryId(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    !RETRY_ID_PATTERN.test(value)
  )
    throw new TypeError("Request retryId must be a safe identifier.");
  return value;
}
