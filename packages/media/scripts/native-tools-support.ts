import { open, readFile, rm, stat } from "node:fs/promises";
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

/**
 * A writer fills the lock file microseconds after creating it, so a payload
 * that still does not parse after this long was left by something else (the
 * pre-#6328 kernel lock left an empty file behind on shared cache volumes).
 */
const UNREADABLE_LOCK_GRACE_MS = 10_000;

function parseLockPayload(raw: string): { pid: number } | undefined {
  try {
    const parsed = LockFilePayloadSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

async function evictStaleLockIfDead(
  lockFile: string,
  isProcessAlive: (pid: number) => boolean,
): Promise<boolean> {
  let raw: string;
  let modifiedMs: number;
  try {
    const [content, stats] = await Promise.all([
      readFile(lockFile, "utf8"),
      stat(lockFile),
    ]);
    raw = content;
    modifiedMs = stats.mtimeMs;
  } catch {
    // Lock may have just been released (ENOENT) or is still open in its
    // holder; retry until timeout.
    return false;
  }
  const payload = parseLockPayload(raw);
  const stale =
    payload === undefined
      ? Date.now() - modifiedMs > UNREADABLE_LOCK_GRACE_MS
      : !isProcessAlive(payload.pid);
  if (!stale) return false;
  await rm(lockFile, { force: true });
  return true;
}

/**
 * Lock file holding `{ pid, createdAt }`, created atomically with `wx`. Used
 * where no kernel lock is available (Windows). A holder that dies leaves the
 * file behind; it is evicted once its PID is gone, or, when its payload never
 * became readable, once it is older than {@link UNREADABLE_LOCK_GRACE_MS}.
 */
export async function acquirePidFileLock(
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

const KERNEL_LOCK_HOLDER = String.raw`import fcntl, os, sys
fd = os.open(sys.argv[1], os.O_CREAT | os.O_RDWR, 0o600)
fcntl.flock(fd, fcntl.LOCK_EX)
sys.stdout.write("locked\n")
sys.stdout.flush()
sys.stdin.buffer.read()`;

/**
 * Exclusive flock held by a child process until release. The kernel frees
 * the lock whenever the holder exits for any reason, including a killed CI
 * pod, so there is never a stale lock to evict, and the lock file's content
 * (or an empty file left by an older implementation) does not matter. Every
 * pod that mounts the shared cache volume on one node shares one kernel.
 */
export async function acquireKernelLock(
  lockFile: string,
): Promise<() => Promise<void>> {
  const python = Bun.which("python3");
  if (python === null) {
    throw new Error(`python3 is required to lock native tools at ${lockFile}`);
  }
  const holder = Bun.spawn([python, "-c", KERNEL_LOCK_HOLDER, lockFile], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const reader = holder.stdout.getReader();
  const chunk = await reader.read();
  reader.releaseLock();
  const text =
    chunk.value === undefined ? "" : new TextDecoder().decode(chunk.value);
  if (!text.startsWith("locked")) {
    const stderr = await new Response(holder.stderr).text();
    holder.kill("SIGKILL");
    await holder.exited;
    throw new Error(
      `Failed to acquire native tools lock ${lockFile}: ${stderr.trim()}`,
    );
  }
  return async () => {
    await holder.stdin.end();
    await holder.exited;
  };
}

/** Kernel lock on POSIX; the PID-file lock where flock does not exist. */
export function acquireAdvisoryLock(
  lockFile: string,
): Promise<() => Promise<void>> {
  return process.platform === "win32"
    ? acquirePidFileLock(lockFile)
    : acquireKernelLock(lockFile);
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
