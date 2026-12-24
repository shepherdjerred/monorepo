// Shared CLI entrypoint and JSONL event helpers for detached Herdr workers
// (`herdr-new-worktree` and `herdr-takeover`).
import { appendFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  buildHeadlessSpaceArgs,
  parseWorkerCliArgs,
  readWindowsDpapiSecret,
} from "./herdr-worker-cli-args.ts";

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

export type WorkerRunOptions = {
  readonly json: boolean;
};

export type WorkerCliConfig = {
  readonly argv: readonly string[];
  readonly binaryName: string;
  readonly dialogLabel: string;
  readonly requestVariable: string;
  readonly eventsPath: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly onStatus: () => Promise<number>;
  readonly onRun: (
    requestJson: string,
    options: WorkerRunOptions,
  ) => Promise<number>;
};

export async function dispatchWorkerCli(
  config: WorkerCliConfig,
): Promise<number> {
  const action = parseWorkerCliArgs({
    argv: config.argv,
    requestVariable: config.requestVariable,
    env: config.env ?? Bun.env,
  });
  if (action.kind === "status") return config.onStatus();
  if (action.kind === "run")
    return config.onRun(action.payload, { json: action.json });
  if (action.kind === "missing_env_json") {
    process.stdout.write(
      `${JSON.stringify({ ok: false, error: action.error })}\n`,
    );
    return 2;
  }
  console.error(
    `Usage: ${config.binaryName} '<request json>' | --request-env [--json] | --status\nStarted by the Herdr ${config.dialogLabel} dialog (--request-env reads ${config.requestVariable}); results go to ${config.eventsPath}`,
  );
  return 2;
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

/**
 * Build `hc run` arguments for headless agent launches when `herdr-app` has no
 * GUI window or socket. Returns null for non-agent spaces (`argv` absent).
 */
export function headlessSpaceArgs(
  args: Record<string, unknown>,
  labels?: Readonly<Record<string, string>>,
): string[] | null {
  return buildHeadlessSpaceArgs(args, labels);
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
