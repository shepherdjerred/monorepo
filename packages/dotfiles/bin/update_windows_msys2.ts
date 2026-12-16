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
