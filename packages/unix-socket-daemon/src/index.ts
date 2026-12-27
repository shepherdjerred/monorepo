/**
 * Scaffolding shared by the repo's local unix-socket HTTP daemons (toolkit
 * discord, mc-harness): the socket server with a `/shutdown` route, the idle
 * TTL, the 0600 state file, signal handling, cross-process startup locking,
 * and the PID identity check that keeps `stop` and `start` from clobbering a
 * live daemon or signalling a recycled PID.
 */
import {
  access,
  appendFile,
  chmod,
  mkdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import {
  type DaemonErrorHandler,
  flushDaemonErrors,
  reportDaemonError,
} from "#src/errors.ts";
import { acquireAndRunWithLock, terminateChildPid } from "#src/start-lock.ts";

export type LogLine = (msg: string, extra?: Record<string, unknown>) => void;
export type DaemonStartLockOptions = {
  lockPath: string;
  /** Startup timeout (ms): locks older than this are treated as wedged and broken. Defaults to 60_000. */
  timeoutMs?: number;
  /** Optional explicit stale threshold override (ms). Defaults to `timeoutMs`. */
  staleMs?: number;
  /** Optional total wait budget (ms) before giving up on acquiring the lock. */
  waitMs?: number;
  pollMs?: number;
};

export class AlreadyRunningError extends Error {
  readonly pid: number;
  readonly socketPath: string;

  constructor(pid: number, socketPath: string) {
    super(`Daemon is already running (pid ${String(pid)}) on ${socketPath}`);
    this.name = "AlreadyRunningError";
    this.pid = pid;
    this.socketPath = socketPath;
  }
}

/** One JSONL line per event in `<logsDir>/daemon-YYYY-MM-DD.log`. Never pass secrets. */
export function jsonlLogger(logsDir: string): LogLine {
  return (msg, extra = {}) => {
    const now = new Date().toISOString();
    const line = `${JSON.stringify({ ts: now, msg, ...extra })}\n`;
    void appendFile(path.join(logsDir, `daemon-${now.slice(0, 10)}.log`), line);
  };
}

/** Parses `90m`, `4h`, `30s` or bare seconds into seconds. */
export function parseTtl(raw: string): number {
  const match = /^(\d+)([hms]?)$/u.exec(raw.trim());
  if (match === null) {
    throw new Error(
      `Invalid TTL "${raw}" — use a number with optional s/m/h suffix, e.g. 90m or 4h`,
    );
  }
  const value = Number.parseInt(match[1] ?? "", 10);
  const unit = match[2] ?? "";
  const multiplier = unit === "h" ? 3600 : unit === "m" ? 60 : 1;
  return value * multiplier;
}

/**
 * Whether `target` exists, including unix sockets. `Bun.file().exists()` is
 * false for sockets, and on Windows `stat`/`lstat` fail with EACCES on a live
 * AF_UNIX socket (a reparse point), so check with `access` instead.
 */
export async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return !(
      error instanceof Error &&
      "code" in error &&
      error.code === "ESRCH"
    );
  }
}

/**
 * The command that prints `pid`'s command line on platforms without `/proc`:
 * `ps` on macOS, and the process's CIM record on Windows, which ships no POSIX
 * `ps` (Git Bash's MSYS `ps` rejects `-o`).
 */
export function processCommandArgv(
  pid: number,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (platform === "win32") {
    return [
      "powershell",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `(Get-CimInstance Win32_Process -Filter "ProcessId = ${String(pid)}").CommandLine`,
    ];
  }
  return ["ps", "-o", "command=", "-p", String(pid)];
}

/**
 * The process's full command line, or null when no such process exists.
 * Linux reads `/proc/<pid>/cmdline` (slim containers ship no `ps`); other
 * platforms ask `processCommandArgv`.
 */
export async function processCommand(pid: number): Promise<string | null> {
  if (process.platform === "linux") {
    // /proc reports size 0, so read to EOF rather than trusting stat.
    let raw: string;
    try {
      raw = await readFile(`/proc/${String(pid)}/cmdline`, "utf8");
    } catch {
      return null;
    }
    const command = raw.replaceAll("\0", " ").trim();
    return command.length > 0 ? command : null;
  }
  const ps = Bun.spawn(processCommandArgv(pid), {
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const [out, code] = await Promise.all([
    new Response(ps.stdout).text(),
    ps.exited,
  ]);
  const command = out.trim();
  return code === 0 && command.length > 0 ? command : null;
}

function extractNumericPid(value: unknown): number | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (
      key === "pid" &&
      typeof entry === "number" &&
      Number.isInteger(entry) &&
      entry > 0
    ) {
      return entry;
    }
  }
  return null;
}

async function readSavedStatePid(statePath: string): Promise<number | null> {
  try {
    const raw = await readFile(statePath, "utf8");
    return extractNumericPid(JSON.parse(raw));
  } catch {
    return null;
  }
}

async function probeSocketStatus(
  socketPath: string,
): Promise<{ reachable: false } | { reachable: true; pid: number | null }> {
  if (!(await pathExists(socketPath))) {
    return { reachable: false };
  }
  try {
    const response = await fetch("http://daemon/status", {
      unix: socketPath,
      signal: AbortSignal.timeout(1500),
    });
    const text = await response.text();
    try {
      return { reachable: true, pid: extractNumericPid(JSON.parse(text)) };
    } catch {
      return { reachable: true, pid: null };
    }
  } catch {
    return { reachable: false };
  }
}

export type DaemonIdentityOptions = {
  statusPid?: number | undefined;
  marker?: string | undefined;
  entryMatch?: string | undefined;
  socketPath?: string | undefined;
};

/**
 * True only when `pid` is provably the daemon: either its own `/status`
 * reported this PID, `socketPath` responds on behalf of `pid`, or the live
 * process command line contains `marker` / `entryMatch` (the daemon's entry
 * point). A PID from a stale state file may have been recycled by an unrelated
 * process, which must never be signalled or mistaken for a live daemon.
 */
export async function isDaemonPid(
  pid: number,
  options: DaemonIdentityOptions,
): Promise<boolean> {
  if (options.statusPid !== undefined) {
    return options.statusPid === pid;
  }
  if (!pidAlive(pid)) {
    return false;
  }
  const match = options.marker ?? options.entryMatch;
  if (options.socketPath !== undefined) {
    const probe = await probeSocketStatus(options.socketPath);
    if (probe.reachable) {
      if (probe.pid !== null) {
        return probe.pid === pid;
      }
      if (match === undefined || match.length === 0) {
        return true;
      }
    }
  }
  if (match !== undefined && match.length > 0) {
    const command = await processCommand(pid);
    return command?.includes(match) === true;
  }
  return false;
}

/** A state-file PID that is alive and provably still the daemon. */
export async function daemonRunning(
  pid: number,
  marker: string,
): Promise<boolean> {
  return pidAlive(pid) && (await isDaemonPid(pid, { marker }));
}

export type StopOutcome = "not-running" | "stale" | "exited" | "terminated";

/**
 * After a `/shutdown` request, waits for the daemon PID to exit and sends
 * SIGTERM only when the PID is still provably the daemon. A stale state file
 * whose PID now belongs to another process reports `stale` and signals nothing.
 */
export async function stopDaemonPid(
  pid: number | null,
  options: { statusPid?: number | undefined; marker: string; waitMs: number },
): Promise<StopOutcome> {
  if (pid === null || !pidAlive(pid)) {
    return "not-running";
  }
  if (
    !(await isDaemonPid(pid, {
      statusPid: options.statusPid,
      marker: options.marker,
    }))
  ) {
    return "stale";
  }
  const deadline = Date.now() + options.waitMs;
  while (Date.now() < deadline && pidAlive(pid)) {
    await Bun.sleep(200);
  }
  // Re-prove identity right before signalling: the PID may have been reused.
  if (!pidAlive(pid) || !(await isDaemonPid(pid, { marker: options.marker }))) {
    return "exited";
  }
  process.kill(pid, "SIGTERM");
  return "terminated";
}

/**
 * Serializes concurrent daemon lifecycle operations across processes via an
 * atomic `<lockPath>` directory containing `owner.pid` + process identity.
 * Stale locks from dead or recycled PIDs are broken safely without stealing a
 * live owner's lock.
 */
export function withDaemonStartLock<T>(
  options: DaemonStartLockOptions,
  fn: () => Promise<T>,
): Promise<T> {
  return acquireAndRunWithLock(options, fn);
}

/**
 * Terminates a failed or timed-out spawned daemon process (`SIGTERM`, then
 * `SIGKILL` after `graceMs`) so wedged `unref()`ed background children never leak.
 */
export function terminateDaemonChild(
  pid: number | undefined,
  options?: { graceMs?: number; pollMs?: number },
): Promise<void> {
  return terminateChildPid(pid, options);
}

async function assertNoLiveDaemon(
  statePath: string,
  socketPath: string,
  entryMatch: string | undefined,
): Promise<void> {
  const savedPid = await readSavedStatePid(statePath);
  const socketProbe = await probeSocketStatus(socketPath);
  if (socketProbe.reachable) {
    const activePid = socketProbe.pid ?? savedPid ?? 0;
    throw new AlreadyRunningError(activePid, socketPath);
  }
  if (savedPid === null || savedPid === process.pid) {
    return;
  }
  if (
    entryMatch !== undefined &&
    (await isDaemonPid(savedPid, { socketPath, entryMatch }))
  ) {
    throw new AlreadyRunningError(savedPid, socketPath);
  }
}

export type UnixDaemonOptions = {
  socketPath: string;
  statePath: string;
  /** Written to `statePath` (mode 0600) once the socket is listening. */
  state: unknown;
  /** Optional command-line substring identifying this daemon in `ps`. */
  marker?: string | undefined;
  entryMatch?: string | undefined;
  ttlSeconds: number;
  /** Epoch ms of the last client request; the daemon exits once idle past the TTL. */
  lastActivity: () => number;
  handle: (url: URL, request: Request) => Promise<Response> | Response;
  /** Daemon-specific teardown, run before the socket closes. */
  onShutdown: () => Promise<void>;
  /** Periodic work (e.g. reaping), never run concurrently with itself. */
  onTick?: () => Promise<void>;
  /** Called on unhandled request, tick, or shutdown errors (e.g. to report to Errors). */
  onError?: DaemonErrorHandler;
  /** Awaited during shutdown before exiting so queued error reports are flushed. */
  flushErrors?: () => Promise<void>;
  log: LogLine;
  tickMs?: number;
  /** Overridable for tests. */
  exit?: (code: number) => void;
  handleSignals?: boolean;
};

export type UnixDaemon = {
  shutdown: (reason: string) => Promise<void>;
};

export async function serveUnixDaemon(
  options: UnixDaemonOptions,
): Promise<UnixDaemon> {
  const { socketPath, statePath, ttlSeconds, log } = options;
  const exit = options.exit ?? ((code: number) => process.exit(code));
  await assertNoLiveDaemon(
    statePath,
    socketPath,
    options.marker ?? options.entryMatch,
  );
  await mkdir(path.dirname(socketPath), { recursive: true, mode: 0o700 });
  await rm(socketPath, { force: true });

  let shuttingDown = false;
  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let tickInFlight = false;
  const shutdown = async (reason: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    log("shutting down", { reason });
    if (tickTimer !== null) clearInterval(tickTimer);
    try {
      await options.onShutdown();
    } catch (error: unknown) {
      await reportDaemonError(options.onError, error, "shutdown", log);
      log("shutdown hook failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    await flushDaemonErrors(options.flushErrors, log);
    await server.stop(true);
    await rm(socketPath, { force: true });
    await rm(statePath, { force: true });
    exit(0);
  };

  const server = Bun.serve({
    unix: socketPath,
    async fetch(request): Promise<Response> {
      const url = new URL(request.url);
      if (url.pathname === "/shutdown") {
        setTimeout(() => {
          void shutdown("shutdown requested");
        }, 50);
        return Response.json({ ok: true });
      }
      try {
        return await options.handle(url, request);
      } catch (error: unknown) {
        await reportDaemonError(options.onError, error, "request", log);
        throw error;
      }
    },
  });
  await chmod(socketPath, 0o600);

  tickTimer = setInterval(() => {
    if (Date.now() - options.lastActivity() > ttlSeconds * 1000) {
      void shutdown(`idle TTL of ${String(ttlSeconds)}s reached`);
      return;
    }
    const onTick = options.onTick;
    if (onTick === undefined || tickInFlight) {
      return;
    }
    tickInFlight = true;
    void (async () => {
      try {
        await onTick();
      } catch (error) {
        await reportDaemonError(options.onError, error, "tick", log);
        log("tick failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      } finally {
        tickInFlight = false;
      }
    })();
  }, options.tickMs ?? 30_000);

  await mkdir(path.dirname(statePath), { recursive: true });
  await writeFile(statePath, JSON.stringify(options.state, null, 2), {
    mode: 0o600,
  });

  if (options.handleSignals ?? true) {
    process.on("SIGINT", () => {
      void shutdown("SIGINT");
    });
    process.on("SIGTERM", () => {
      void shutdown("SIGTERM");
    });
  }
  return { shutdown };
}
