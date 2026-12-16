import { open, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

const LockFilePayloadSchema = z.object({
  pid: z.number().int().positive(),
  createdAt: z.string(),
});

const ErrorCodeSchema = z.object({
  code: z.string(),
});

function errorCode(error: unknown): string | undefined {
  const parsed = ErrorCodeSchema.safeParse(error);
  return parsed.success ? parsed.data.code : undefined;
}

function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // ESRCH means the PID is gone; EPERM means it is alive under another owner.
    return errorCode(error) !== "ESRCH";
  }
}

async function tryCreateLockFile(
  lockFile: string,
): Promise<(() => Promise<void>) | undefined> {
  try {
    const handle = await open(lockFile, "wx", 0o600);
    try {
      await handle.writeFile(
        JSON.stringify({
          pid: process.pid,
          createdAt: new Date().toISOString(),
        }),
      );
    } catch (writeError) {
      await handle.close();
      await rm(lockFile, { force: true });
      throw writeError;
    }
    await handle.close();
    return async () => {
      await rm(lockFile, { force: true });
    };
  } catch (error) {
    if (errorCode(error) !== "EEXIST") {
      throw error;
    }
    return undefined;
  }
}

async function evictStaleLockIfDead(
  lockFile: string,
  isProcessAlive: (pid: number) => boolean,
): Promise<boolean> {
  try {
    const raw = await readFile(lockFile, "utf8");
    const parsed = LockFilePayloadSchema.safeParse(JSON.parse(raw));
    if (parsed.success && !isProcessAlive(parsed.data.pid)) {
      await rm(lockFile, { force: true });
      return true;
    }
  } catch {
    // Lock may have just been released (ENOENT) or is mid-write; retry until timeout.
  }
  return false;
}

export async function acquireAdvisoryLock(
  lockFile: string,
  options: {
    timeoutMs?: number;
    pollIntervalMs?: number;
    isProcessAlive?: (pid: number) => boolean;
  } = {},
): Promise<() => Promise<void>> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const pollIntervalMs = options.pollIntervalMs ?? 50;
  const isProcessAlive = options.isProcessAlive ?? defaultIsProcessAlive;
  const deadline = Date.now() + timeoutMs;

  let remaining = deadline - Date.now();
  while (remaining >= 0) {
    const release = await tryCreateLockFile(lockFile);
    if (release !== undefined) {
      return release;
    }
    if (await evictStaleLockIfDead(lockFile, isProcessAlive)) {
      remaining = deadline - Date.now();
      continue;
    }
    remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await Bun.sleep(Math.min(pollIntervalMs, remaining));
    remaining = deadline - Date.now();
  }

  throw new Error(`Timed out waiting for native tools lock ${lockFile}`);
}

export function exeName(
  base: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === "win32" ? `${base}.exe` : base;
}

export function dotnetRuntimeIdentifier(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string {
  if (platform === "darwin" && arch === "arm64") {
    return "osx-arm64";
  }
  if (platform === "darwin" && arch === "x64") {
    return "osx-x64";
  }
  if (platform === "linux" && arch === "arm64") {
    return "linux-arm64";
  }
  if (platform === "linux" && arch === "x64") {
    return "linux-x64";
  }
  if (platform === "win32" && arch === "arm64") {
    return "win-arm64";
  }
  if (platform === "win32" && arch === "x64") {
    return "win-x64";
  }
  throw new Error(
    `Unsupported platform/arch for Media native tools: ${platform}/${arch}`,
  );
}

export function resolveRegexOracleBinary(
  publishDir: string,
  platform: NodeJS.Platform = process.platform,
): string {
  return path.join(publishDir, exeName("RegexOracle", platform));
}

export function resolveVenvPaths(
  venvDir: string,
  platform: NodeJS.Platform = process.platform,
): { readonly venvPython: string; readonly ffsubsyncBin: string } {
  if (platform === "win32") {
    return {
      venvPython: path.join(venvDir, "Scripts", "python.exe"),
      ffsubsyncBin: path.join(venvDir, "Scripts", "ffsubsync.exe"),
    };
  }
  return {
    venvPython: path.join(venvDir, "bin", "python"),
    ffsubsyncBin: path.join(venvDir, "bin", "ffsubsync"),
  };
}

export function resolveLinkedToolPaths(
  binDir: string,
  platform: NodeJS.Platform = process.platform,
): {
  readonly regexOracle: string;
  readonly ffsubsync: string;
  readonly mediaSubtitleAnalysis: string;
} {
  const suffix = platform === "win32" ? ".cmd" : "";
  return {
    regexOracle: path.join(binDir, `RegexOracle${suffix}`),
    ffsubsync: path.join(binDir, `ffsubsync${suffix}`),
    mediaSubtitleAnalysis: path.join(
      binDir,
      `media-subtitle-analysis${suffix}`,
    ),
  };
}
