import { spawn } from "node:child_process";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import {
  type BrowserTrpcClient,
  createBrowserClient,
} from "@shepherdjerred/browser/client";
import {
  type DaemonState,
  DaemonStateSchema,
  type DaemonStatus,
  DaemonStatusSchema,
} from "@shepherdjerred/browser/fleet-contract";
import {
  DAEMON_ENTRY,
  DEFAULT_DAEMON_TTL_SECONDS,
  PROTOCOL_VERSION,
  resolveBrowserPaths,
  RuntimeHintSchema,
} from "@shepherdjerred/browser/protocol/paths.ts";
import { withDaemonStartLock } from "@shepherdjerred/unix-socket-daemon";
import { repoRoot } from "#lib/deployed/git.ts";
import {
  attachRunningDaemon,
  cleanDeadDaemonFiles,
  cleanupFailedDaemonStart,
  dailyDaemonLogPath,
  probeUnixDaemonStatus,
  readDaemonStateFile,
  shutdownUnixDaemon,
} from "#lib/unix-daemon-client.ts";

// Cold Windows starts can spend over 20s loading the daemon entry under
// workstation load. Ready daemons still return as soon as the probe succeeds.
const STARTUP_TIMEOUT_MS = process.platform === "win32" ? 60_000 : 20_000;
const DEFAULT_BROWSER_HUB_URL = "https://browser.tailnet-1a49.ts.net";

function resolveBrowserHeartbeatEnv(): Record<string, string | undefined> {
  const deviceToken = Bun.env["BROWSER_DEVICE_TOKEN"]?.trim();
  if (deviceToken === undefined || deviceToken.length === 0) return {};
  const hubUrl = Bun.env["BROWSER_HUB_URL"]?.trim();
  return {
    BROWSER_HUB_URL:
      hubUrl !== undefined && hubUrl.length > 0
        ? hubUrl
        : DEFAULT_BROWSER_HUB_URL,
    BROWSER_DEVICE_TOKEN: deviceToken,
  };
}

export function browserPaths() {
  return resolveBrowserPaths();
}

export function browserDaemonLogPath(): string {
  return dailyDaemonLogPath(browserPaths().logsDir);
}

export function readBrowserDaemonState(): Promise<DaemonState | null> {
  return readDaemonStateFile(browserPaths().statePath, (raw) => {
    const parsed = DaemonStateSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  });
}

export function assertBrowserProtocol(status: DaemonStatus): void {
  if (status.protocolVersion !== PROTOCOL_VERSION) {
    throw new Error(
      `browser daemon speaks protocol ${String(status.protocolVersion)} but toolkit speaks ${String(PROTOCOL_VERSION)}. Run \`toolkit browser daemon stop && toolkit browser daemon start\`.`,
    );
  }
}

export function probeBrowserDaemonStatus(): Promise<DaemonStatus | null> {
  return probeUnixDaemonStatus({
    socketPath: browserPaths().socketPath,
    label: "browser daemon",
    parse: (raw) => DaemonStatusSchema.parse(raw),
  });
}

export function cleanDeadBrowserDaemonFiles(): Promise<boolean> {
  const paths = browserPaths();
  return cleanDeadDaemonFiles({
    lockPath: paths.startLockPath,
    socketPath: paths.socketPath,
    statePath: paths.statePath,
    marker: DAEMON_ENTRY,
    readState: readBrowserDaemonState,
    probeStatus: probeBrowserDaemonStatus,
  });
}

export async function resolveBrowserRepoRoot(): Promise<string> {
  const envRoot = Bun.env["TOOLKIT_BROWSER_REPO_ROOT"]?.trim();
  if (envRoot !== undefined && envRoot.length > 0) {
    return envRoot;
  }
  const gitRoot = await repoRoot();
  if (gitRoot !== null) {
    const candidate = path.join(gitRoot, DAEMON_ENTRY);
    if (await Bun.file(candidate).exists()) {
      return gitRoot;
    }
  }
  const hintFile = Bun.file(browserPaths().runtimeHintPath);
  if (await hintFile.exists()) {
    const parsed = RuntimeHintSchema.safeParse(
      JSON.parse(await hintFile.text()),
    );
    if (parsed.success) {
      const candidate = path.join(parsed.data.repoRoot, DAEMON_ENTRY);
      if (await Bun.file(candidate).exists()) {
        return parsed.data.repoRoot;
      }
    }
  }
  throw new Error(
    "Could not locate packages/browser daemon entry. Run `bun run --cwd packages/toolkit install:local` inside the monorepo checkout or set TOOLKIT_BROWSER_REPO_ROOT.",
  );
}

export async function recordBrowserRuntimeHint(root: string): Promise<void> {
  const paths = browserPaths();
  await mkdir(paths.rootDir, { recursive: true, mode: 0o700 });
  await Bun.write(
    paths.runtimeHintPath,
    `${JSON.stringify({ repoRoot: root, updatedAt: new Date().toISOString() }, null, 2)}\n`,
  );
}

export function ensureBrowserDaemon(
  ttlSeconds: number = DEFAULT_DAEMON_TTL_SECONDS,
): Promise<{ status: DaemonStatus; started: boolean }> {
  const paths = browserPaths();
  return withDaemonStartLock(
    { lockPath: paths.startLockPath, timeoutMs: STARTUP_TIMEOUT_MS + 10_000 },
    async () => {
      const attached = await attachRunningDaemon({
        label: "browser daemon",
        marker: DAEMON_ENTRY,
        readState: readBrowserDaemonState,
        probeStatus: probeBrowserDaemonStatus,
        validate: assertBrowserProtocol,
      });
      if (attached !== null) {
        return { status: attached, started: false };
      }

      const root = await resolveBrowserRepoRoot();
      const entry = path.join(root, DAEMON_ENTRY);
      const bun = Bun.which("bun");
      if (bun === null) {
        throw new Error("bun is required on PATH to run the browser daemon.");
      }

      await mkdir(paths.logsDir, { recursive: true, mode: 0o700 });
      await rm(paths.socketPath, { force: true });
      await rm(paths.statePath, { force: true });

      const heartbeatEnv = resolveBrowserHeartbeatEnv();
      const child = spawn(bun, ["run", entry], {
        cwd: root,
        detached: true,
        stdio: ["ignore", "ignore", "pipe"],
        windowsHide: true,
        env: {
          ...Bun.env,
          ...heartbeatEnv,
          OP_SERVICE_ACCOUNT_TOKEN: undefined,
          TOOLKIT_BROWSER_DAEMON_TTL: `${String(ttlSeconds)}s`,
        },
      });

      const startup: { error?: Error } = {};
      child.once("error", (error) => {
        startup.error = error;
      });
      let stderrBuf = "";
      child.stderr.on("data", (chunk: Buffer) => {
        if (stderrBuf.length < 4096) {
          stderrBuf += chunk.toString("utf8");
        }
      });

      try {
        const deadline = Date.now() + STARTUP_TIMEOUT_MS;
        while (Date.now() < deadline) {
          if (startup.error !== undefined) {
            throw new Error("Could not spawn the browser daemon", {
              cause: startup.error,
            });
          }
          if (child.exitCode !== null || child.signalCode !== null) {
            await cleanupFailedDaemonStart({
              pid: child.pid,
              exitCode: child.exitCode ?? 1,
              socketPath: paths.socketPath,
              statePath: paths.statePath,
            });
            throw new Error(
              `browser daemon exited before readiness (${String(child.exitCode ?? child.signalCode)}): ${stderrBuf.trim() || "no stderr"}`,
            );
          }
          const status = await probeBrowserDaemonStatus();
          if (status !== null) {
            assertBrowserProtocol(status);
            return { status, started: true };
          }
          await new Promise((resolve) => {
            setTimeout(resolve, 150);
          });
        }

        await cleanupFailedDaemonStart({
          pid: child.pid,
          exitCode: child.exitCode,
          socketPath: paths.socketPath,
          statePath: paths.statePath,
        });
        throw new Error(
          `browser daemon did not become ready within ${String(STARTUP_TIMEOUT_MS)}ms (pid ${String(child.pid)}). Logs: ${browserDaemonLogPath()}${stderrBuf.trim() ? `\n${stderrBuf.trim()}` : ""}`,
        );
      } finally {
        child.stderr.destroy();
        child.unref();
      }
    },
  );
}

export async function stopBrowserDaemon(): Promise<boolean> {
  const paths = browserPaths();
  const wasRunning = (await probeBrowserDaemonStatus()) !== null;
  await shutdownUnixDaemon({
    socketPath: paths.socketPath,
    statePath: paths.statePath,
    lockPath: paths.startLockPath,
    marker: DAEMON_ENTRY,
    waitMs: 5000,
    readState: readBrowserDaemonState,
    probeStatus: probeBrowserDaemonStatus,
  });
  return wasRunning;
}

export async function getBrowserClient(options?: {
  readonly serverUrl?: string | undefined;
  readonly token?: string | undefined;
  readonly timeoutMs?: number | undefined;
}): Promise<BrowserTrpcClient> {
  const url = options?.serverUrl ?? Bun.env["BROWSER_URL"]?.trim();
  if (url !== undefined && url.length > 0) {
    return createBrowserClient({
      kind: "http",
      baseUrl: url,
      token: options?.token ?? Bun.env["BROWSER_TOKEN"],
      timeoutMs: options?.timeoutMs ?? 60_000,
    });
  }
  await ensureBrowserDaemon();
  return createBrowserClient({
    kind: "unix",
    socketPath: browserPaths().socketPath,
    timeoutMs: options?.timeoutMs ?? 60_000,
  });
}

export async function reapBrowserDaemonSessions(): Promise<{
  readonly running: boolean;
  readonly reaped: readonly string[];
}> {
  const status = await probeBrowserDaemonStatus();
  if (status === null) {
    return { running: false, reaped: [] };
  }
  const client = createBrowserClient({
    kind: "unix",
    socketPath: browserPaths().socketPath,
    timeoutMs: 10_000,
  });
  const reaped = await client.reap.mutate();
  return { running: true, reaped };
}

export type BrowserLeaseTeardownResult = {
  readonly ok: boolean;
  readonly skipped?: boolean | undefined;
  readonly detail?: string | undefined;
};

export async function reapBrowserLeaseTarget(
  target: string,
): Promise<BrowserLeaseTeardownResult> {
  const status = await probeBrowserDaemonStatus();
  if (status === null) {
    return { ok: true, skipped: true, detail: "browser daemon not running" };
  }
  const client = createBrowserClient({
    kind: "unix",
    socketPath: browserPaths().socketPath,
    timeoutMs: 10_000,
  });
  const trimmed = target.trim();
  try {
    if (trimmed.startsWith("ses_")) {
      await client.sessions.revoke.mutate({ sessionId: trimmed });
      return { ok: true };
    }
    if (trimmed.startsWith("tab_")) {
      await client.tabs.close.mutate({ tabId: trimmed });
      return { ok: true };
    }
    return {
      ok: true,
      skipped: true,
      detail: `unrecognized browser target "${trimmed}"`,
    };
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
    };
  }
}
