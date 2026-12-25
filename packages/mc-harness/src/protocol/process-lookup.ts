export class ProcessLookupError extends Error {
  readonly code: "tool-missing" | "tool-failed";

  constructor(
    message: string,
    code: "tool-missing" | "tool-failed",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ProcessLookupError";
    this.code = code;
  }
}

export type SyncSpawnResult = {
  exitCode: number | null;
  stdout: string | Uint8Array;
  stderr?: string | Uint8Array;
};

export type SyncSpawn = (
  cmd: readonly string[],
  options: {
    stdout: "pipe" | "ignore";
    stderr: "pipe" | "ignore";
    env?: Record<string, string | undefined>;
    windowsHide: true;
  },
) => SyncSpawnResult;

export type ProcessLookupOptions = {
  platform?: NodeJS.Platform;
  selfPid?: number;
  spawnSync?: SyncSpawn;
  env?: Record<string, string | undefined>;
};

export type ProcessQueryCommand = {
  cmd: string[];
  env?: Record<string, string | undefined>;
};

const POWERSHELL_FIND_BY_CMDLINE_SCRIPT =
  "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:MC_PROCESS_QUERY) } | ForEach-Object { $_.ProcessId }";

const POWERSHELL_IS_RUNNING_BY_NAME_SCRIPT =
  "$name = $env:MC_PROCESS_NAME; $exe = if ($name.EndsWith('.exe', [StringComparison]::OrdinalIgnoreCase)) { $name } else { \"$name.exe\" }; Get-CimInstance Win32_Process | Where-Object { $_.Name -ieq $name -or $_.Name -ieq $exe } | Select-Object -First 1 -ExpandProperty ProcessId";

function escapePgrepRegex(pattern: string): string {
  return pattern.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

function decodeOutput(output: string | Uint8Array | undefined): string {
  if (output === undefined) return "";
  return typeof output === "string" ? output : new TextDecoder().decode(output);
}

function defaultSpawnSync(
  cmd: readonly string[],
  options: {
    stdout: "pipe" | "ignore";
    stderr: "pipe" | "ignore";
    env?: Record<string, string | undefined>;
    windowsHide: true;
  },
): SyncSpawnResult {
  const result = Bun.spawnSync([...cmd], {
    stdout: options.stdout,
    stderr: options.stderr,
    ...(options.env === undefined ? {} : { env: options.env }),
    windowsHide: true,
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout ?? "",
    ...(result.stderr === undefined ? {} : { stderr: result.stderr }),
  };
}

function runLookupCommand(
  query: ProcessQueryCommand,
  options: {
    spawnSync: SyncSpawn;
    stdout: "pipe" | "ignore";
    stderr?: "pipe" | "ignore";
  },
): SyncSpawnResult {
  try {
    return options.spawnSync(query.cmd, {
      stdout: options.stdout,
      stderr: options.stderr ?? "pipe",
      ...(query.env === undefined ? {} : { env: query.env }),
      windowsHide: true,
    });
  } catch (error) {
    const executable = query.cmd[0] ?? "process-lookup";
    throw new ProcessLookupError(
      `Process lookup tool "${executable}" could not be started: ${error instanceof Error ? error.message : String(error)}`,
      "tool-missing",
      { cause: error },
    );
  }
}

function formatFailure(prefix: string, result: SyncSpawnResult): string {
  const detail = decodeOutput(result.stderr).trim();
  return detail.length > 0 ? `${prefix}: ${detail}` : prefix;
}

/** Builds the command used to find PIDs whose command line contains `substring`. */
export function buildFindPidsByCommandLineCommand(
  substring: string,
  platform: NodeJS.Platform = process.platform,
  baseEnv: Record<string, string | undefined> = Bun.env,
): ProcessQueryCommand {
  if (platform === "win32") {
    return {
      cmd: [
        "powershell.exe",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        POWERSHELL_FIND_BY_CMDLINE_SCRIPT,
      ],
      env: { ...baseEnv, MC_PROCESS_QUERY: substring },
    };
  }
  return {
    cmd: ["pgrep", "-f", "--", escapePgrepRegex(substring)],
  };
}

/** Builds the command used to read the full command line for `pid`. */
export function buildProcessCommandLineCommand(
  pid: number,
  platform: NodeJS.Platform = process.platform,
): ProcessQueryCommand {
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new ProcessLookupError(
      `Invalid process ID: ${String(pid)}`,
      "tool-failed",
    );
  }
  if (platform === "win32") {
    return {
      cmd: [
        "powershell.exe",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `(Get-CimInstance Win32_Process -Filter "ProcessId = ${pid.toString()}").CommandLine`,
      ],
    };
  }
  return {
    cmd: ["ps", "-p", pid.toString(), "-o", "command="],
  };
}

/** Builds the command used to check whether a process with exact name `processName` is running. */
export function buildIsProcessRunningByNameCommand(
  processName: string,
  platform: NodeJS.Platform = process.platform,
  baseEnv: Record<string, string | undefined> = Bun.env,
): ProcessQueryCommand {
  if (platform === "win32") {
    return {
      cmd: [
        "powershell.exe",
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        POWERSHELL_IS_RUNNING_BY_NAME_SCRIPT,
      ],
      env: { ...baseEnv, MC_PROCESS_NAME: processName },
    };
  }
  return {
    cmd: ["pgrep", "-x", "--", processName],
  };
}

/** Parses newline-separated PIDs, excluding invalid entries and `selfPid`. */
export function parsePidList(output: string, selfPid = process.pid): number[] {
  const seen = new Set<number>();
  const pids: number[] = [];
  for (const line of output.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const pid = Number(trimmed);
    if (
      pid === selfPid ||
      pid <= 1 ||
      !Number.isInteger(pid) ||
      seen.has(pid)
    ) {
      continue;
    }
    seen.add(pid);
    pids.push(pid);
  }
  return pids;
}

/** Returns the command line for `pid`, or `null` if the process is no longer present. */
export function getProcessCommandLine(
  pid: number,
  options: ProcessLookupOptions = {},
): string | null {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const platform = options.platform ?? process.platform;
  const spawnSync = options.spawnSync ?? defaultSpawnSync;
  const query = buildProcessCommandLineCommand(pid, platform);
  const result = runLookupCommand(query, { spawnSync, stdout: "pipe" });
  if (platform !== "win32" && result.exitCode === 1) return null;
  if (result.exitCode !== 0) {
    throw new ProcessLookupError(
      formatFailure(`Could not inspect process ${pid.toString()}`, result),
      "tool-failed",
    );
  }
  const text = decodeOutput(result.stdout).trim();
  return text.length > 0 ? text : null;
}

/**
 * Finds running PIDs whose full command line contains `substring` verbatim.
 * On POSIX, verifies each `pgrep` hit with `ps` to prevent regex/truncation mismatches.
 */
export function findPidsByCommandLine(
  substring: string,
  options: ProcessLookupOptions = {},
): number[] {
  if (substring.length === 0) return [];
  const platform = options.platform ?? process.platform;
  const selfPid = options.selfPid ?? process.pid;
  const spawnSync = options.spawnSync ?? defaultSpawnSync;
  const query = buildFindPidsByCommandLineCommand(
    substring,
    platform,
    options.env ?? Bun.env,
  );
  const result = runLookupCommand(query, { spawnSync, stdout: "pipe" });
  if (platform !== "win32" && result.exitCode === 1) return [];
  if (result.exitCode !== 0) {
    throw new ProcessLookupError(
      formatFailure("Could not inspect running processes", result),
      "tool-failed",
    );
  }
  const candidates = parsePidList(decodeOutput(result.stdout), selfPid);
  if (platform === "win32") return candidates;
  return candidates.filter(
    (pid) => getProcessCommandLine(pid, options)?.includes(substring) === true,
  );
}

/** Returns whether any process with exact executable name `processName` is running. */
export function isProcessRunningByName(
  processName: string,
  options: ProcessLookupOptions = {},
): boolean {
  if (processName.length === 0) return false;
  const platform = options.platform ?? process.platform;
  const spawnSync = options.spawnSync ?? defaultSpawnSync;
  const query = buildIsProcessRunningByNameCommand(
    processName,
    platform,
    options.env ?? Bun.env,
  );
  const result = runLookupCommand(query, {
    spawnSync,
    stdout: platform === "win32" ? "pipe" : "ignore",
  });
  if (platform !== "win32" && result.exitCode === 1) return false;
  if (result.exitCode !== 0) {
    throw new ProcessLookupError(
      formatFailure(
        `Could not check whether process "${processName}" is running`,
        result,
      ),
      "tool-failed",
    );
  }
  return platform === "win32"
    ? parsePidList(decodeOutput(result.stdout), -1).length > 0
    : true;
}
