import path from "node:path";
import { createHash } from "node:crypto";
import { CLIENT_PROJECT } from "#protocol/paths.ts";
import { findSessionPids } from "./prism-process.ts";

/** What the mod reads from `-Dstorm.client.session` (Session.java). */
export type ClientBootstrap = {
  socket: string;
  artifacts: string;
  server: string;
  target?: "live" | "capture";
};

export type LaunchSpec = {
  repoRoot: string;
  bootstrapPath: string;
  bootstrap: ClientBootstrap;
  gameDir: string;
  username: string;
  logPath: string;
};

export type LaunchedClient = {
  pid: number;
  exited: Promise<number>;
  exitCode: () => number | null;
  failureReason?: () => string | undefined;
  kill: (signal: NodeJS.Signals) => void | Promise<void>;
};

export type ClientLauncher = (
  spec: LaunchSpec,
) => LaunchedClient | Promise<LaunchedClient>;

function signalIgnoreGone(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH"))
      throw error;
  }
}

export function gradleLaunchArgs(spec: LaunchSpec): string[] {
  const project = path.join(spec.repoRoot, CLIENT_PROJECT);
  // runClient holds Gradle's project-cache lock until the game exits. Reuse
  // the cache across starts of one name while isolating concurrent clients
  // and daemon instances that share a worktree.
  const cacheKey = createHash("sha256")
    .update(
      JSON.stringify([path.dirname(spec.bootstrap.artifacts), spec.username]),
    )
    .digest("hex");
  const gradleCacheDir = path.join(
    project,
    ".gradle",
    "harness-client",
    cacheKey,
  );
  return [
    "mise",
    "exec",
    "--",
    "gradle",
    "-p",
    project,
    "--project-cache-dir",
    gradleCacheDir,
    "runClient",
    `-PpreviewSession=${spec.bootstrapPath}`,
    `-PpreviewGameDir=${spec.gameDir}`,
    `-PpreviewUsername=${spec.username}`,
    "--console=plain",
    "--no-daemon",
  ];
}

/** `mise exec -- gradle -p packages/the-storm/client runClient …` from the repo. */
export const gradleLauncher: ClientLauncher = (spec) => {
  const log = Bun.file(spec.logPath);
  const isPosix = process.platform !== "win32";
  const child = Bun.spawn(gradleLaunchArgs(spec), {
    cwd: spec.repoRoot,
    stdout: log,
    stderr: log,
    stdin: "ignore",
    detached: isPosix,
    env: {
      ...Bun.env,
      OP_SERVICE_ACCOUNT_TOKEN: undefined,
      MC_BRIDGE_TOKEN: undefined,
    },
    windowsHide: true,
  });
  const terminateLeftoverJvms = (signal: NodeJS.Signals): void => {
    let pids: number[];
    try {
      pids = findSessionPids(spec.bootstrapPath);
    } catch {
      // Process lookup failure must never reject child.exited or take down the daemon.
      return;
    }
    for (const pid of pids) {
      signalIgnoreGone(pid, signal);
    }
  };
  return {
    pid: child.pid,
    exited: (async () => {
      try {
        return await child.exited;
      } finally {
        terminateLeftoverJvms("SIGKILL");
      }
    })(),
    exitCode: () => child.exitCode,
    kill: (signal) => {
      if (isPosix && child.pid > 1) {
        signalIgnoreGone(-child.pid, signal);
      }
      try {
        child.kill(signal);
      } catch {
        // Child may have already exited while forked JVMs remain.
      }
      terminateLeftoverJvms(signal);
    },
  };
};
