import path from "node:path";

const winPath = path.win32;
const MSYS_ROOT = String.raw`C:\msys64`;
const MSYS_BIN = winPath.join(MSYS_ROOT, "usr", "bin");

export type Msys2Process = {
  readonly imageName: string;
  readonly pid: number;
};

export type Msys2Command = {
  readonly executable: string;
  readonly args: readonly string[];
};

export type Msys2CommandOutput = {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
};

export type Msys2CaptureCommand = (
  command: Msys2Command,
) => Promise<Msys2CommandOutput>;

type Msys2UpdateDeps = {
  readonly runCommand: (command: Msys2Command) => Promise<void>;
  readonly captureCommand: Msys2CaptureCommand;
  readonly fileExists: (filePath: string) => Promise<boolean>;
  readonly listMsys2Processes: () => Promise<readonly Msys2Process[]>;
  readonly log: (message: string) => void;
};

type Msys2UpdateOptions = {
  readonly dryRun: boolean;
  readonly allowMsys2Restart: boolean;
};

export const MSYS2_CORE_PACKAGES: readonly string[] = [
  "msys2-runtime",
  "msys2-runtime-3.3",
  "msys2-runtime-devel",
  "filesystem",
  "pacman",
  "pacman-mirrors",
  "bash",
  "mintty",
  "msys2-launcher",
];

const MSYS2_CORE_PACKAGE_SET = new Set(
  MSYS2_CORE_PACKAGES.map((pkg) => pkg.toLowerCase()),
);

const MSYS2_CORE_RESTART_REGEX =
  /terminate MSYS2 without returning to shell|terminate MSYS2|all MSYS2 processes including this terminal|all MSYS2 processes|core system (?:packages|upgrade)/i;

export function parsePacmanQuOutput(output: string): string[] {
  const packages: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const pkg = /^(\S+)\s+\S+\s+->\s+\S+/.exec(line)?.[1];
    if (pkg !== undefined && !seen.has(pkg)) {
      seen.add(pkg);
      packages.push(pkg);
    }
  }
  return packages;
}

export function findPendingMsys2CorePackages(
  pendingPackages: readonly string[],
): string[] {
  return pendingPackages.filter((pkg) =>
    MSYS2_CORE_PACKAGE_SET.has(pkg.toLowerCase()),
  );
}

export function isMsys2CoreRestartMessage(output: string): boolean {
  return MSYS2_CORE_RESTART_REGEX.test(output);
}

export function parseTasklistMsys2Csv(
  csvOutput: string,
  excludedPids: ReadonlySet<number> = new Set<number>(),
): Msys2Process[] {
  const processes: Msys2Process[] = [];
  const seenPids = new Set<number>();

  for (const rawLine of csvOutput.replace(/^\u{FEFF}/u, "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('"')) continue;
    const fields = [...line.matchAll(/"([^"]*)"/g)].flatMap((match) =>
      match[1] === undefined ? [] : [match[1]],
    );
    const imageName = fields[0]?.trim();
    const pidText = fields[1]?.trim();
    if (
      imageName === undefined ||
      pidText === undefined ||
      imageName.length === 0 ||
      !/^\d+$/.test(pidText)
    ) {
      continue;
    }
    const pid = Number.parseInt(pidText, 10);
    if (pid <= 0 || excludedPids.has(pid) || seenPids.has(pid)) continue;
    seenPids.add(pid);
    processes.push({ imageName, pid });
  }
  return processes;
}

export function collectProcessTreePids(
  rootPid: number,
  rows: readonly { readonly pid: number; readonly parentPid: number }[],
): Set<number> {
  const childrenByParent = new Map<number, number[]>();
  for (const row of rows) {
    const list = childrenByParent.get(row.parentPid);
    if (list === undefined) {
      childrenByParent.set(row.parentPid, [row.pid]);
    } else {
      list.push(row.pid);
    }
  }
  const tree = new Set<number>([rootPid]);
  const queue = [rootPid];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) continue;
    for (const childPid of childrenByParent.get(current) ?? []) {
      if (!tree.has(childPid)) {
        tree.add(childPid);
        queue.push(childPid);
      }
    }
  }
  return tree;
}

function parseWin32ProcessRows(
  rawJson: string,
): { readonly pid: number; readonly parentPid: number }[] {
  const trimmed = rawJson.trim();
  if (trimmed.length === 0) return [];
  const parsed: unknown = JSON.parse(trimmed);
  const items: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  const rows: { readonly pid: number; readonly parentPid: number }[] = [];
  for (const item of items) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      continue;
    }
    const map = new Map<string, unknown>(Object.entries(item));
    const pid = map.get("ProcessId");
    const parentPid = map.get("ParentProcessId");
    if (
      typeof pid === "number" &&
      typeof parentPid === "number" &&
      Number.isInteger(pid) &&
      Number.isInteger(parentPid)
    ) {
      rows.push({ pid, parentPid });
    }
  }
  return rows;
}

export async function listHostMsys2Processes(
  captureCommand: Msys2CaptureCommand,
  ownPid: number = process.pid,
): Promise<Msys2Process[]> {
  const result = await captureCommand({
    executable: "tasklist",
    args: ["/m", "msys-2.0.dll", "/fo", "csv", "/nh"],
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `[tasklist /m msys-2.0.dll] exited with code ${result.exitCode.toString()}`,
    );
  }
  const initial = parseTasklistMsys2Csv(result.stdout, new Set([ownPid]));
  if (initial.length === 0) return [];

  let excludedTree = new Set<number>([ownPid]);
  try {
    const treeQuery = await captureCommand({
      executable: "powershell.exe",
      args: [
        "-NoLogo",
        "-NoProfile",
        "-Command",
        "Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId | ConvertTo-Json -Compress",
      ],
    });
    if (treeQuery.exitCode === 0) {
      excludedTree = collectProcessTreePids(
        ownPid,
        parseWin32ProcessRows(treeQuery.stdout),
      );
    }
  } catch {
    // Fall back to excluding ownPid alone if CIM enumeration is unavailable.
  }
  return initial.filter((proc) => !excludedTree.has(proc.pid));
}

async function runOrLogMsys2(
  deps: Msys2UpdateDeps,
  options: Msys2UpdateOptions,
  command: Msys2Command,
): Promise<void> {
  if (options.dryRun) {
    deps.log(`[dry-run] ${command.executable} ${command.args.join(" ")}`);
    return;
  }
  await deps.runCommand(command);
}

async function queryPendingPacmanPackages(
  deps: Msys2UpdateDeps,
  bashExe: string,
): Promise<string[]> {
  const queryResult = await deps.captureCommand({
    executable: bashExe,
    args: ["-lc", "pacman -Qu"],
  });
  const stderr = queryResult.stderr.trim();
  if (
    queryResult.exitCode === 1 &&
    queryResult.stdout.trim().length === 0 &&
    stderr.length === 0
  ) {
    return [];
  }
  if (
    (queryResult.exitCode !== 0 && queryResult.exitCode !== 1) ||
    (queryResult.exitCode === 1 && stderr.length > 0)
  ) {
    const suffix = stderr.length > 0 ? `: ${stderr}` : "";
    throw new Error(
      `[pacman -Qu] exited with code ${queryResult.exitCode.toString()}${suffix}`,
    );
  }
  return parsePacmanQuOutput(queryResult.stdout);
}

async function describePacmanCoreDeferral(
  deps: Msys2UpdateDeps,
  options: Msys2UpdateOptions,
  pendingPackages: readonly string[],
): Promise<string | undefined> {
  if (options.allowMsys2Restart) {
    return undefined;
  }
  const pendingCore = findPendingMsys2CorePackages(pendingPackages);
  if (pendingCore.length === 0) {
    return undefined;
  }
  const activeProcesses = await deps.listMsys2Processes();
  if (activeProcesses.length === 0) {
    return undefined;
  }
  const processSummary = activeProcesses
    .map((proc) => `${proc.imageName}:${proc.pid.toString()}`)
    .join(", ");
  return `Deferring MSYS2 upgrade: pending core package(s) (${pendingCore.join(", ")}) require terminating MSYS2 while unrelated MSYS2 process(es) are active (${processSummary}). Close them and run update again (or re-run update with --allow-msys2-restart).`;
}

async function runPacmanUpgrade(
  deps: Msys2UpdateDeps,
  options: Msys2UpdateOptions,
  bashExe: string,
  needsDiffutils: boolean,
): Promise<string | undefined> {
  const syncCmd: Msys2Command = {
    executable: bashExe,
    args: ["-lc", "pacman -Sy --noconfirm"],
  };
  const upgradeCmd: Msys2Command = {
    executable: bashExe,
    args: [
      "-lc",
      needsDiffutils
        ? "pacman -Su --needed --noconfirm diffutils"
        : "pacman -Su --noconfirm",
    ],
  };
  if (options.dryRun) {
    deps.log(`[dry-run] ${syncCmd.executable} ${syncCmd.args.join(" ")}`);
    deps.log(`[dry-run] ${bashExe} -lc pacman -Qu`);
    deps.log(`[dry-run] ${upgradeCmd.executable} ${upgradeCmd.args.join(" ")}`);
    return undefined;
  }

  await deps.runCommand(syncCmd);
  const pendingPackages = await queryPendingPacmanPackages(deps, bashExe);
  if (!needsDiffutils && pendingPackages.length === 0) {
    deps.log("[pacman] All MSYS2 packages are up to date.");
    return undefined;
  }
  const deferral = await describePacmanCoreDeferral(
    deps,
    options,
    pendingPackages,
  );
  if (deferral !== undefined) return deferral;

  const firstPass = await deps.captureCommand(upgradeCmd);
  if (firstPass.stdout.trim().length > 0)
    deps.log(`[pacman] ${firstPass.stdout.trim()}`);
  if (firstPass.stderr.trim().length > 0)
    deps.log(`[pacman] ${firstPass.stderr.trim()}`);
  const needsSecondPass = isMsys2CoreRestartMessage(
    `${firstPass.stdout}\n${firstPass.stderr}`,
  );
  if (!needsSecondPass && firstPass.exitCode !== 0) {
    throw new Error(
      `[pacman -Su] exited with code ${firstPass.exitCode.toString()}`,
    );
  }
  if (needsSecondPass) await deps.runCommand(upgradeCmd);
  return undefined;
}

async function runFishCommands(
  deps: Msys2UpdateDeps,
  options: Msys2UpdateOptions,
  fishExe: string,
  commands: readonly string[],
): Promise<string[]> {
  const results = await Promise.allSettled(
    commands.map((command) =>
      runOrLogMsys2(deps, options, {
        executable: fishExe,
        args: ["-c", command],
      }),
    ),
  );
  const failures: string[] = [];
  for (const result of results) {
    if (result.status === "rejected") {
      failures.push(
        result.reason instanceof Error
          ? result.reason.message
          : String(result.reason),
      );
    }
  }
  return failures;
}

export async function updateMsys2AndFish(
  deps: Msys2UpdateDeps,
  options: Msys2UpdateOptions,
): Promise<{ pending: readonly string[]; failures: readonly string[] }> {
  const bashExe = winPath.join(MSYS_BIN, "bash.exe");
  const fishExe = winPath.join(MSYS_BIN, "fish.exe");
  const cmpExe = winPath.join(MSYS_BIN, "cmp.exe");
  const hasFish = await deps.fileExists(fishExe);
  const needsDiffutils = hasFish && !(await deps.fileExists(cmpExe));
  const pending: string[] = [];

  if (await deps.fileExists(bashExe)) {
    const deferral = await runPacmanUpgrade(
      deps,
      options,
      bashExe,
      needsDiffutils,
    );
    if (deferral !== undefined) pending.push(deferral);
  }

  const failures: string[] = [];
  if (!hasFish) return { pending, failures };
  const fishCommands = ["fish_update_completions"];
  if (options.dryRun || (await deps.fileExists(cmpExe))) {
    fishCommands.unshift("fisher update");
  } else {
    const missing = "Fisher update requires MSYS2 diffutils (cmp.exe).";
    if (pending.length > 0) pending.push(missing);
    else failures.push(missing);
  }
  failures.push(
    ...(await runFishCommands(deps, options, fishExe, fishCommands)),
  );
  return { pending, failures };
}
