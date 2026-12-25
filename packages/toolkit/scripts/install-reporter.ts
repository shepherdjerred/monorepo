import { AGENT_DAEMON_LABEL } from "#lib/agent/daemon.ts";
import type { CapturedResult } from "#lib/spawn-capture.ts";
import type { InstallPlatform } from "./install-core.ts";

/** Scheduled Task defined by packages/dotfiles-windows. */
export const WINDOWS_REPORTER_TASK = "ToolkitAgentReporter";

export type CommandRunner = (
  argv: readonly string[],
) => Promise<CapturedResult>;

/** `launchctl print` exits: no such GUI domain, and no such service in it. */
const LAUNCHCTL_NOT_LOADED_EXITS = new Set([112, 113]);

/**
 * Stops the reporter task, waits for the old reporter to exit, starts the task,
 * and waits for a new reporter.
 *
 * Stopping the task ends only its `wscript` host. `agent-reporter.ps1` notices
 * that, kills its `toolkit agent daemon run` child, and then releases a mutex. A
 * launch before that release exits at once, so the start must follow the exit.
 */
export const WINDOWS_RESTART_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$name = '${WINDOWS_REPORTER_TASK}'
$task = Get-ScheduledTask | Where-Object { $_.TaskName -eq $name }
if (-not $task) { 'not-installed'; exit 0 }
if ($task.State -eq 'Disabled') { 'disabled'; exit 0 }

function Get-Reporter {
  @(Get-CimInstance Win32_Process -Filter 'Name = ''toolkit.exe'' OR Name = ''pwsh.exe''' |
    Where-Object {
      $_.ProcessId -ne $PID -and (
        ($_.Name -eq 'toolkit.exe' -and $_.CommandLine -match 'agent\\s+daemon\\s+run') -or
        ($_.Name -eq 'pwsh.exe' -and $_.CommandLine -match 'agent-reporter\\.ps1'))
    })
}

$old = @(Get-Reporter | ForEach-Object { $_.ProcessId })
Stop-ScheduledTask -InputObject $task
$deadline = (Get-Date).AddSeconds(15)
do {
  $left = @(Get-Reporter | Where-Object { $old -contains $_.ProcessId } | ForEach-Object { $_.ProcessId })
  if ($left.Count -eq 0) { break }
  Start-Sleep -Milliseconds 250
} while ((Get-Date) -lt $deadline)

Start-ScheduledTask -InputObject $task
if ($left.Count -gt 0) {
  throw ('the old reporter is still running (PID {0})' -f ($left -join ', '))
}
$deadline = (Get-Date).AddSeconds(15)
do {
  $new = @(Get-Reporter | Where-Object { $_.Name -eq 'toolkit.exe' -and $old -notcontains $_.ProcessId })
  if ($new.Count -gt 0) { 'restarted'; exit 0 }
  Start-Sleep -Milliseconds 250
} while ((Get-Date) -lt $deadline)
throw 'no new reporter process appeared after starting the task'
`;

function failureDetail(result: CapturedResult): string {
  return (
    result.stderr.trim() ||
    result.stdout.trim() ||
    `exit code ${String(result.exitCode)}`
  );
}

async function restartDarwin(run: CommandRunner, uid: number): Promise<string> {
  const target = `gui/${String(uid)}/${AGENT_DAEMON_LABEL}`;
  const loaded = await run(["launchctl", "print", target]);
  if (LAUNCHCTL_NOT_LOADED_EXITS.has(loaded.exitCode)) {
    return `Skipped agent reporter restart: ${AGENT_DAEMON_LABEL} is not loaded`;
  }
  if (loaded.exitCode !== 0) throw new Error(failureDetail(loaded));
  const restarted = await run(["launchctl", "kickstart", "-k", target]);
  if (restarted.exitCode !== 0) throw new Error(failureDetail(restarted));
  return `Restarted agent reporter ${AGENT_DAEMON_LABEL}`;
}

async function restartWindows(run: CommandRunner): Promise<string> {
  const result = await run([
    "pwsh",
    "-NoProfile",
    "-NonInteractive",
    // An encoded command otherwise writes its errors as CLIXML.
    "-OutputFormat",
    "Text",
    // Encoded so no layer of Windows argument quoting can alter the script.
    "-EncodedCommand",
    Buffer.from(WINDOWS_RESTART_SCRIPT, "utf16le").toString("base64"),
  ]);
  if (result.exitCode !== 0) throw new Error(failureDetail(result));
  const outcome = result.stdout.trim();
  switch (outcome) {
    case "restarted":
      return `Restarted agent reporter task ${WINDOWS_REPORTER_TASK}`;
    case "not-installed":
      return `Skipped agent reporter restart: task ${WINDOWS_REPORTER_TASK} is not installed`;
    case "disabled":
      return `Skipped agent reporter restart: task ${WINDOWS_REPORTER_TASK} is disabled`;
    default:
      throw new Error(`unexpected restart output: ${outcome}`);
  }
}

/**
 * Restarts the host's agent reporter so it runs the binary just installed, and
 * returns the line to print. A host without a reporter is skipped.
 */
export async function restartAgentReporter(options: {
  readonly platform: InstallPlatform;
  readonly binary: string;
  readonly uid: number;
  readonly run: CommandRunner;
}): Promise<string> {
  const { platform, binary, uid, run } = options;
  if (platform === "linux") {
    return "Skipped agent reporter restart: Linux has no reporter service";
  }
  try {
    return platform === "darwin"
      ? await restartDarwin(run, uid)
      : await restartWindows(run);
  } catch (error: unknown) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `toolkit WAS installed to ${binary}, but restarting the agent reporter failed, so it may still run the old binary: ${reason}`,
      { cause: error },
    );
  }
}
