import { access, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import { artifactsTokenEnv } from "#src/node/artifacts-client.ts";
import {
  startEgressProxy,
  type EgressProxy,
} from "#src/node/sandbox/egress-proxy.ts";
import { runManagedProcess, type ExecResult } from "#src/node/exec-process.ts";
import { ExecTokenRegistry } from "#src/node/sandbox/exec-tokens.ts";
import {
  createSiteAccess,
  type DecideForCommand,
} from "#src/node/sandbox/site-access.ts";
import { explainSandboxDenial } from "#src/node/sandbox/sandbox-hints.ts";
import {
  buildSeatbeltProfile,
  sandboxDirs,
} from "#src/node/sandbox/seatbelt-profile.ts";

const HOMEBREW_GNU_PACKAGES = [
  "coreutils",
  "findutils",
  "gnu-sed",
  "grep",
  "gnu-tar",
  "gnu-which",
  "gawk",
] as const;

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function resolveModernBash(): Promise<string> {
  for (const candidate of ["/opt/homebrew/bin/bash", "/usr/local/bin/bash"]) {
    if (await pathExists(candidate)) return candidate;
  }
  return "/bin/bash";
}

async function resolveGnuBinDirs(): Promise<readonly string[]> {
  const dirs: string[] = [];
  for (const pkg of HOMEBREW_GNU_PACKAGES) {
    for (const prefix of ["/opt/homebrew/opt", "/usr/local/opt"]) {
      const candidate = path.join(prefix, pkg, "libexec", "gnubin");
      if (await pathExists(candidate)) dirs.push(candidate);
    }
  }
  return dirs;
}

export type ExecOptions = {
  readonly sessionId: string;
  readonly sessionDir?: string;
  readonly toolCallId: string;
  readonly cwd?: string;
  readonly timeoutMs?: number;
  readonly detached?: boolean;
  readonly detachedLogPath?: string;
  readonly delegateDepth?: number;
  readonly signal?: AbortSignal;
  readonly onChunk?: (stream: "stdout" | "stderr", chunk: string) => void;
};

/** "unchecked" only where there is no sandbox to check: tests and Linux. */
export type SandboxState = "unchecked" | "checking" | "ok" | "blocked";

export type ExecutionTarget = {
  readonly id: string;
  /** Where scripts for a command go; must be readable inside the sandbox. */
  readonly tmpDir?: string;
  readonly exec: (command: string, options: ExecOptions) => Promise<ExecResult>;
  readonly execArgv: (
    argv: readonly string[],
    options: ExecOptions,
  ) => Promise<ExecResult>;
};

export function scriptTmpDir(target: ExecutionTarget): string {
  return target.tmpDir ?? os.tmpdir();
}

export function resolveSeatbeltSessionDir(
  config: IrisDaemonConfig,
  options: Pick<ExecOptions, "sessionId" | "sessionDir">,
): string | undefined {
  const trimmed = options.sessionDir?.trim();
  if (trimmed !== undefined && trimmed !== "") return trimmed;
  return options.sessionId === "home"
    ? path.join(config.chatsDir, "home")
    : undefined;
}

function buildSanitizedEnv(
  config: IrisDaemonConfig,
  options: ExecOptions,
  runtimePaths: {
    readonly bashBin: string;
    readonly gnuDirs: readonly string[];
  },
  confinement: {
    readonly sessionDir: string | undefined;
    readonly token: string;
    readonly proxyPort: number;
  },
): Record<string, string> {
  const home = os.homedir();
  const resolvedSessionDir = confinement.sessionDir;
  const { tmp, cache } = sandboxDirs(config.irisHome);
  // The token tells the proxy which chat's approvals this command may use.
  const proxyUrl = `http://iris:${confinement.token}@127.0.0.1:${String(confinement.proxyPort)}`;
  const existingPath = Bun.env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin";
  const pathParts = [
    config.binDir,
    path.join(home, ".local", "share", "mise", "shims"),
    path.join(home, ".bun", "bin"),
    path.join(home, ".local", "bin"),
    ...runtimePaths.gnuDirs,
    "/opt/homebrew/bin",
    existingPath,
  ];
  return {
    HOME: home,
    USER: Bun.env["USER"] ?? "jerred",
    LANG: Bun.env["LANG"] ?? "en_US.UTF-8",
    TERM: "xterm-256color",
    SHELL: runtimePaths.bashBin,
    PATH: pathParts.join(":"),
    TMPDIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    // Private caches: a shared one could hand altered packages to programs
    // that run outside the sandbox.
    XDG_CACHE_HOME: cache,
    UV_CACHE_DIR: path.join(cache, "uv"),
    BUN_INSTALL_CACHE_DIR: path.join(cache, "bun"),
    MISE_CACHE_DIR: path.join(cache, "mise"),
    MISE_STATE_DIR: path.join(cache, "mise-state"),
    npm_config_cache: path.join(cache, "npm"),
    MPLCONFIGDIR: path.join(cache, "matplotlib"),
    HTTP_PROXY: proxyUrl,
    HTTPS_PROXY: proxyUrl,
    ALL_PROXY: proxyUrl,
    http_proxy: proxyUrl,
    https_proxy: proxyUrl,
    all_proxy: proxyUrl,
    // The user's Git settings are outside the readable folders.
    GIT_CONFIG_GLOBAL: "/dev/null",
    GH_CONFIG_DIR: path.join(cache, "gh"),
    MISE_QUIET: "1",
    UV_NO_PROGRESS: "1",
    LIGHTPANDA_DISABLE_TELEMETRY: "true",
    AGENT_KEY: "iris:jobs",
    AGENT_KIND: "agent",
    AGENT_NAME: "Iris",
    // `toolkit artifacts` has to run in the sandbox. This token can publish and
    // answer comments as Iris, and works only on the tailnet.
    ...artifactsTokenEnv(config.artifactsToken),
    IRIS_HOME: config.irisHome,
    IRIS_BROKER_SOCK: config.brokerSocketPath,
    IRIS_EXEC_TOKEN: confinement.token,
    IRIS_SESSION_ID: options.sessionId,
    IRIS_TOOL_CALL_ID: options.toolCallId,
    IRIS_DELEGATE_DEPTH: String(options.delegateDepth ?? 0),
    ...(resolvedSessionDir === undefined
      ? {}
      : {
          IRIS_CHAT_DIR: resolvedSessionDir,
          IRIS_SCRATCH: path.join(resolvedSessionDir, "scratch"),
        }),
    ...(options.detachedLogPath === undefined
      ? {}
      : { IRIS_DETACHED_LOG: options.detachedLogPath }),
    ASTRO_DEV_BACKGROUND: "0",
    ASTRO_PREVIEW_BACKGROUND: "0",
  };
}

export class LocalJobsSeatbeltTarget implements ExecutionTarget {
  readonly id = "jobs-local";
  readonly tmpDir: string;
  readonly execTokens = new ExecTokenRegistry();
  private readonly config: IrisDaemonConfig;
  private readonly decideSite: DecideForCommand | undefined;
  private proxy: Promise<EgressProxy> | null = null;
  private lockdown: Promise<string | null> | null = null;
  private checkState: SandboxState = "unchecked";
  private runtimePaths: {
    readonly bashBin: string;
    readonly gnuDirs: readonly string[];
  } | null = null;

  constructor(
    config: IrisDaemonConfig,
    /** Without this, no homelab site can be approved. */
    approvals?: Omit<Parameters<typeof createSiteAccess>[0], "tokens">,
  ) {
    this.config = config;
    this.decideSite =
      approvals === undefined
        ? undefined
        : createSiteAccess({ ...approvals, tokens: this.execTokens });
    this.tmpDir = sandboxDirs(config.irisHome).tmp;
  }

  private ensureProxy(): Promise<EgressProxy> {
    this.proxy ??= startEgressProxy(this.decideSite);
    return this.proxy;
  }

  /**
   * Holds commands until the check settles, and refuses them for good when it
   * returns a reason. A check that throws refuses them too.
   */
  requireSandboxCheck(
    check: () => Promise<string | null>,
  ): Promise<string | null> {
    this.checkState = "checking";
    this.lockdown = this.settleCheck(check);
    return this.lockdown;
  }

  private async settleCheck(
    check: () => Promise<string | null>,
  ): Promise<string | null> {
    let reason: string | null;
    try {
      reason = await check();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      reason = `the sandbox check did not finish (${detail})`;
    }
    this.checkState = reason === null ? "ok" : "blocked";
    return reason;
  }

  get sandboxState(): SandboxState {
    return this.checkState;
  }

  private async ensureRuntimePaths(): Promise<{
    readonly bashBin: string;
    readonly gnuDirs: readonly string[];
  }> {
    if (this.runtimePaths !== null) return this.runtimePaths;
    const [bashBin, gnuDirs] = await Promise.all([
      resolveModernBash(),
      resolveGnuBinDirs(),
    ]);
    this.runtimePaths = { bashBin, gnuDirs };
    return this.runtimePaths;
  }

  async exec(command: string, options: ExecOptions): Promise<ExecResult> {
    const { bashBin } = await this.ensureRuntimePaths();
    return this.execArgv([bashBin, "--norc", "-c", command], options);
  }

  async execArgv(
    innerArgv: readonly string[],
    options: ExecOptions,
  ): Promise<ExecResult> {
    const refused = await this.lockdown;
    if (refused !== null) {
      return {
        exitCode: 126,
        stdout: "",
        stderr: `[iris: shell tools are off because ${refused}. Tell Jerred; other tools still work.]`,
        durationMs: 0,
        timedOut: false,
      };
    }
    return this.run(innerArgv, options);
  }

  /** Runs a command in the sandbox without waiting for the check, for the check itself. */
  async run(
    innerArgv: readonly string[],
    options: ExecOptions,
  ): Promise<ExecResult> {
    const started = Date.now();
    const timeoutMs = options.timeoutMs ?? 60_000;
    const runtimePaths = await this.ensureRuntimePaths();
    const resolvedSessionDir = resolveSeatbeltSessionDir(this.config, options);
    const scratchDir =
      resolvedSessionDir === undefined
        ? undefined
        : path.join(resolvedSessionDir, "scratch");
    if (scratchDir !== undefined) {
      await mkdir(scratchDir, { recursive: true });
    }
    const { tmp, cache } = sandboxDirs(this.config.irisHome);
    await Promise.all([
      mkdir(tmp, { recursive: true, mode: 0o700 }),
      mkdir(cache, { recursive: true, mode: 0o700 }),
    ]);
    const cwd = options.cwd ?? scratchDir ?? this.config.workspaceDir;
    const proxy = await this.ensureProxy();
    const { token, revoke } = this.execTokens.issue({
      sessionId: options.sessionId,
      toolCallId: options.toolCallId,
      delegateDepth: options.delegateDepth ?? 0,
    });
    const env = buildSanitizedEnv(this.config, options, runtimePaths, {
      sessionDir: resolvedSessionDir,
      token,
      proxyPort: proxy.port,
    });
    const sandboxPrefix =
      process.platform === "darwin"
        ? [
            "/usr/bin/sandbox-exec",
            "-p",
            await buildSeatbeltProfile(this.config, {
              sessionDir: resolvedSessionDir,
              proxyPort: proxy.port,
            }),
          ]
        : [];

    if (options.detached === true && options.detachedLogPath !== undefined) {
      await writeFile(options.detachedLogPath, "", "utf8");
      const argv = [
        ...sandboxPrefix,
        runtimePaths.bashBin,
        "-c",
        'exec >"$IRIS_DETACHED_LOG" 2>&1; exec "$@"',
        "--",
        ...innerArgv,
      ];
      const proc = Bun.spawn(argv, {
        cwd,
        env,
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
        onExit: revoke,
      });
      proc.unref();
      return {
        exitCode: 0,
        stdout: `Started detached sandboxed process (pid=${String(proc.pid)})\nLog: ${options.detachedLogPath}`,
        stderr: "",
        durationMs: Date.now() - started,
        timedOut: false,
      };
    }

    try {
      const result = await runManagedProcess({
        argv: [...sandboxPrefix, ...innerArgv],
        cwd,
        env,
        timeoutMs,
        ...(options.signal === undefined ? {} : { signal: options.signal }),
        ...(options.onChunk === undefined ? {} : { onChunk: options.onChunk }),
      });
      const hint = explainSandboxDenial(result);
      return hint === null
        ? result
        : { ...result, stderr: `${result.stderr}\n${hint}`.trim() };
    } finally {
      revoke();
    }
  }
}
