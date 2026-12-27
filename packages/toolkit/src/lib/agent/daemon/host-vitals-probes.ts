import os from "node:os";

const PROBE_TIMEOUT_MS = 1000;
const KB_PER_GB = 1024 * 1024;
const BYTES_PER_GB = 1024 * 1024 * 1024;

export type DiskStats = {
  readonly diskUsedPct: number | null;
  readonly diskFreeGb: number | null;
  readonly inodeUsedPct: number | null;
};

export type LinuxIowaitSnapshot = {
  readonly iowait: number;
  readonly total: number;
};

function roundTenth(value: number): number {
  return Math.round(value * 10) / 10;
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return roundTenth(Math.min(100, Math.max(0, value)));
}

function parsePercentToken(token: string | undefined): number | null {
  if (token === undefined) return null;
  const match = /^(\d{1,3})%$/u.exec(token.trim());
  if (match === null) return null;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed <= 100 ? parsed : null;
}

/**
 * Parses macOS `df -k ~` output, which returns both block and inode stats:
 * `Filesystem 1024-blocks Used Available Capacity iused ifree %iused Mounted on`
 */
export function parseDarwinDfOutput(output: string): DiskStats | null {
  const lines = output
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "");
  const dataLine = lines[1];
  if (dataLine === undefined) return null;
  const cols = dataLine.trim().split(/\s+/u);
  const availKb = Number(cols[3]);
  const diskUsedPct = parsePercentToken(cols[4]);
  const inodeUsedPct = parsePercentToken(cols[7]);
  if (diskUsedPct === null || !Number.isFinite(availKb) || availKb < 0) {
    return null;
  }
  return {
    diskUsedPct,
    diskFreeGb: roundTenth(availKb / KB_PER_GB),
    inodeUsedPct,
  };
}

/**
 * Parses Linux `df -kP ~` (and optional `df -iP ~`) output.
 */
export function parsePosixDfOutput(
  bytesOutput: string,
  inodesOutput?: string,
): DiskStats | null {
  const dataLine = bytesOutput
    .trim()
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "")[1];
  if (dataLine === undefined) return null;
  const cols = dataLine.trim().split(/\s+/u);
  const availKb = Number(cols[3]);
  const diskUsedPct = parsePercentToken(cols[4]);
  if (diskUsedPct === null || !Number.isFinite(availKb) || availKb < 0) {
    return null;
  }
  let inodeUsedPct: number | null = null;
  if (inodesOutput !== undefined) {
    const inodeLine = inodesOutput
      .trim()
      .split(/\r?\n/u)
      .filter((line) => line.trim() !== "")[1];
    if (inodeLine !== undefined) {
      inodeUsedPct = parsePercentToken(inodeLine.trim().split(/\s+/u)[4]);
    }
  }
  return {
    diskUsedPct,
    diskFreeGb: roundTenth(availKb / KB_PER_GB),
    inodeUsedPct,
  };
}

/**
 * Parses Windows PowerShell `Get-PSDrive` JSON (`{"Used":...,"Free":...}`).
 */
export function parseWindowsDiskOutput(output: string): DiskStats | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(output.trim());
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const map = new Map<string, unknown>(Object.entries(parsed));
  const used = map.get("Used");
  const free = map.get("Free");
  if (
    typeof used !== "number" ||
    typeof free !== "number" ||
    !Number.isFinite(used) ||
    !Number.isFinite(free) ||
    used < 0 ||
    free < 0 ||
    used + free <= 0
  ) {
    return null;
  }
  return {
    diskUsedPct: clampPct((used / (used + free)) * 100),
    diskFreeGb: roundTenth(free / BYTES_PER_GB),
    inodeUsedPct: null,
  };
}

/**
 * Parses the aggregate `cpu ...` line of Linux `/proc/stat`.
 * Fields: user nice system idle iowait irq softirq steal ...
 */
export function parseLinuxProcStatIowait(
  content: string,
): LinuxIowaitSnapshot | null {
  const firstLine = content.split(/\r?\n/u)[0]?.trim() ?? "";
  if (!firstLine.startsWith("cpu ")) return null;
  const nums = firstLine
    .slice(4)
    .trim()
    .split(/\s+/u)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n >= 0);
  const iowait = nums[4];
  if (iowait === undefined) return null;
  let total = 0;
  for (const n of nums) total += n;
  return total > 0 ? { iowait, total } : null;
}

export function computeIowaitPct(
  prev: LinuxIowaitSnapshot | undefined,
  curr: LinuxIowaitSnapshot | null,
): number | null {
  if (prev === undefined || curr === null) return null;
  const totalDelta = curr.total - prev.total;
  const iowaitDelta = curr.iowait - prev.iowait;
  if (totalDelta <= 0 || iowaitDelta < 0) return null;
  return clampPct((iowaitDelta / totalDelta) * 100);
}

export function parseProcessCountOutput(output: string): number | null {
  const lines = output
    .trim()
    .split(/\r?\n/u)
    .filter((line) => /^\s*\d+\s*$/u.test(line));
  return lines.length > 0 ? lines.length : null;
}

function runSyncText(argv: string[]): string | null {
  try {
    const res = Bun.spawnSync(argv, {
      stdout: "pipe",
      stderr: "ignore",
      timeout: PROBE_TIMEOUT_MS,
      windowsHide: true,
    });
    return res.exitCode === 0 ? res.stdout.toString() : null;
  } catch {
    return null;
  }
}

export function defaultProbeDisk(
  platform: string,
  targetDir = os.homedir(),
): DiskStats | null {
  if (platform === "darwin") {
    const out = runSyncText(["df", "-k", targetDir]);
    return out === null ? null : parseDarwinDfOutput(out);
  }
  if (platform === "linux") {
    const bytesOut = runSyncText(["df", "-kP", targetDir]);
    if (bytesOut === null) return null;
    const inodesOut = runSyncText(["df", "-iP", targetDir]) ?? undefined;
    return parsePosixDfOutput(bytesOut, inodesOut);
  }
  if (platform === "win32") {
    const out = runSyncText([
      "powershell.exe",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Get-PSDrive C | Select-Object Used,Free | ConvertTo-Json -Compress",
    ]);
    return out === null ? null : parseWindowsDiskOutput(out);
  }
  return null;
}

export function defaultProbeProcessCount(platform: string): number | null {
  if (platform !== "darwin" && platform !== "linux") return null;
  const out = runSyncText(["ps", "-A", "-o", "pid="]);
  return out === null ? null : parseProcessCountOutput(out);
}

export function defaultProbeLinuxIowait(
  platform: string,
): LinuxIowaitSnapshot | null {
  if (platform !== "linux") return null;
  const out = runSyncText(["head", "-n", "1", "/proc/stat"]);
  return out === null ? null : parseLinuxProcStatIowait(out);
}
