import { spawn } from "node:child_process";
import { spawnCapture } from "#lib/spawn-capture.ts";
import { createPinchtabHttpClient } from "./client.ts";
import type { PinchtabClientOptions, PinchtabResult } from "./http.ts";

export const WINDOWS_PINCHTAB_TASK_NAME = "PinchTab";
const DEFAULT_DAEMON_STARTUP_TIMEOUT_MS = 15_000;
const HEALTH_POLL_INTERVAL_MS = 250;

export type PinchtabDaemonMethod =
  | "already-running"
  | "scheduled-task"
  | "server-spawn"
  | "daemon-start";

export type EnsurePinchtabDaemonResult = {
  readonly started: boolean;
  readonly method: PinchtabDaemonMethod;
};

export type CommandExecOutcome = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

export type EnsurePinchtabDaemonOptions = PinchtabClientOptions & {
  readonly platform?: NodeJS.Platform | undefined;
  readonly timeoutMs?: number | undefined;
  readonly pollIntervalMs?: number | undefined;
  readonly taskName?: string | undefined;
  readonly checkHealth?: (() => Promise<PinchtabResult<string>>) | undefined;
  readonly runCommand?:
    | ((argv: readonly string[]) => Promise<CommandExecOutcome>)
    | undefined;
  readonly spawnDetached?:
    | ((executable: string, args: readonly string[]) => void)
    | undefined;
  readonly sleep?: ((ms: number) => Promise<void>) | undefined;
};

async function defaultRunCommand(
  argv: readonly string[],
): Promise<CommandExecOutcome> {
  const [executable] = argv;
  if (executable === undefined || executable.length === 0) {
    return { exitCode: 127, stdout: "", stderr: "empty command" };
  }
  try {
    return await spawnCapture(argv);
  } catch (error: unknown) {
    return {
      exitCode: 127,
      stdout: "",
      stderr: error instanceof Error ? error.message : String(error),
    };
  }
}

function defaultSpawnDetached(
  executable: string,
  args: readonly string[],
): void {
  const child = spawn(executable, [...args], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
}

export function windowsScheduledTaskInspectArgv(
  taskName: string = WINDOWS_PINCHTAB_TASK_NAME,
): readonly string[] {
  const escaped = taskName.replaceAll("'", "''");
  return [
    "powershell.exe",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    `(Get-ScheduledTask -TaskName '${escaped}' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty State)`,
  ];
}

export function windowsScheduledTaskStartArgv(
  taskName: string = WINDOWS_PINCHTAB_TASK_NAME,
): readonly string[] {
  const escaped = taskName.replaceAll("'", "''");
  return [
    "powershell.exe",
    "-NoProfile",
    "-NonInteractive",
    "-Command",
    `Start-ScheduledTask -TaskName '${escaped}'`,
  ];
}

async function waitForPinchtabHealth(options: {
  readonly checkHealth: () => Promise<PinchtabResult<string>>;
  readonly timeoutMs: number;
  readonly pollIntervalMs: number;
  readonly sleep: (ms: number) => Promise<void>;
}): Promise<{ readonly healthy: boolean; readonly lastError?: string }> {
  const deadline = Date.now() + options.timeoutMs;
  let lastError: string | undefined;
  while (Date.now() < deadline) {
    const probe = await options.checkHealth();
    if (probe.success) {
      return { healthy: true };
    }
    lastError = probe.error;
    await options.sleep(options.pollIntervalMs);
  }
  const finalProbe = await options.checkHealth();
  if (finalProbe.success) {
    return { healthy: true };
  }
  const errorText = finalProbe.error ?? lastError;
  return errorText === undefined
    ? { healthy: false }
    : { healthy: false, lastError: errorText };
}

async function startWindowsPinchtabDaemon(options: {
  readonly taskName: string;
  readonly runCommand: (argv: readonly string[]) => Promise<CommandExecOutcome>;
  readonly spawnDetached: (executable: string, args: readonly string[]) => void;
}): Promise<PinchtabDaemonMethod> {
  const taskCheck = await options.runCommand(
    windowsScheduledTaskInspectArgv(options.taskName),
  );
  const taskState = taskCheck.stdout.trim();
  const hasTask = taskCheck.exitCode === 0 && taskState.length > 0;
  if (hasTask) {
    if (taskState.toLowerCase() === "running") {
      return "scheduled-task";
    }
    const startRes = await options.runCommand(
      windowsScheduledTaskStartArgv(options.taskName),
    );
    if (startRes.exitCode === 0) {
      return "scheduled-task";
    }
  }
  options.spawnDetached("pinchtab", ["server"]);
  return "server-spawn";
}

async function startUnixPinchtabDaemon(
  runCommand: (argv: readonly string[]) => Promise<CommandExecOutcome>,
): Promise<PinchtabDaemonMethod> {
  const startRes = await runCommand(["pinchtab", "daemon", "start"]);
  if (startRes.exitCode !== 0) {
    const detail =
      startRes.stderr.trim() ||
      startRes.stdout.trim() ||
      `exit ${String(startRes.exitCode)}`;
    throw new Error(`pinchtab daemon start failed: ${detail}`);
  }
  return "daemon-start";
}

/**
 * Ensure the local PinchTab daemon is reachable.
 *
 * - On Windows (`win32`), `pinchtab daemon start` is unsupported upstream; check
 *   and start the `PinchTab` Scheduled Task when installed, or fall back to
 *   spawning `pinchtab server` detached and hidden (`windowsHide: true`).
 * - On macOS / Linux, invoke `pinchtab daemon start`.
 */
export async function ensurePinchtabDaemon(
  options: EnsurePinchtabDaemonOptions = {},
): Promise<EnsurePinchtabDaemonResult> {
  const platform = options.platform ?? process.platform;
  const timeoutMs = options.timeoutMs ?? DEFAULT_DAEMON_STARTUP_TIMEOUT_MS;
  const pollIntervalMs = options.pollIntervalMs ?? HEALTH_POLL_INTERVAL_MS;
  const taskName = options.taskName ?? WINDOWS_PINCHTAB_TASK_NAME;
  const client = createPinchtabHttpClient(options);
  const checkHealth = options.checkHealth ?? (() => client.health());
  const runCommand = options.runCommand ?? defaultRunCommand;
  const spawnDetached = options.spawnDetached ?? defaultSpawnDetached;
  const sleep = options.sleep ?? ((ms: number) => Bun.sleep(ms));

  const initial = await checkHealth();
  if (initial.success) {
    return { started: false, method: "already-running" };
  }

  const method =
    platform === "win32"
      ? await startWindowsPinchtabDaemon({
          taskName,
          runCommand,
          spawnDetached,
        })
      : await startUnixPinchtabDaemon(runCommand);

  const ready = await waitForPinchtabHealth({
    checkHealth,
    timeoutMs,
    pollIntervalMs,
    sleep,
  });
  if (!ready.healthy) {
    const suffix = ready.lastError === undefined ? "" : ` (${ready.lastError})`;
    throw new Error(
      `PinchTab daemon did not become healthy via ${method} within ${String(timeoutMs)}ms${suffix}`,
    );
  }
  return { started: true, method };
}
