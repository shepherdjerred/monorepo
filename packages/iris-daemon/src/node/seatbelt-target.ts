import { access, mkdir, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { IrisDaemonConfig } from "#src/config/paths.ts";
import { runManagedProcess, type ExecResult } from "#src/node/exec-process.ts";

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

export type ExecutionTarget = {
  readonly id: string;
  readonly exec: (command: string, options: ExecOptions) => Promise<ExecResult>;
  readonly execArgv: (
    argv: readonly string[],
    options: ExecOptions,
  ) => Promise<ExecResult>;
};

function escapeSb(targetPath: string): string {
  return targetPath
    .replaceAll("\\", String.raw`\\`)
    .replaceAll('"', String.raw`\"`);
}

export async function resolvePathAliases(
  targetPath: string,
): Promise<readonly string[]> {
  const set = new Set<string>([targetPath]);
  if (targetPath.startsWith("/var/")) {
    set.add(`/private${targetPath}`);
  } else if (targetPath.startsWith("/private/var/")) {
    set.add(targetPath.slice("/private".length));
  }
  try {
    set.add(await realpath(targetPath));
  } catch {
    // target may not exist yet
  }
  return [...set];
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

function buildWriteAllowSubpaths(
  home: string,
  config: IrisDaemonConfig,
  sessionDir?: string,
): string[] {
  const tmpDir = Bun.env["TMPDIR"]?.replace(/\/+$/u, "");
  const trimmedSessionDir = sessionDir?.trim();
  return [
    config.workspaceDir,
    ...(trimmedSessionDir !== undefined && trimmedSessionDir !== ""
      ? [trimmedSessionDir]
      : []),
    "/tmp",
    "/private/tmp",
    "/var/folders",
    "/private/var/folders",
    ...(tmpDir !== undefined && tmpDir.length > 0 ? [tmpDir] : []),
    path.join(home, ".cache", "uv"),
    path.join(home, ".cache", "bun"),
    path.join(home, ".cache", "typst"),
    path.join(home, ".bun", "install", "cache"),
    path.join(home, "Library", "Caches", "uv"),
    path.join(home, "Library", "Caches", "typst"),
    path.join(home, "Library", "Caches", "com.apple.python"),
  ];
}

export function buildReadDenySubpaths(
  home: string,
  config: IrisDaemonConfig,
): string[] {
  return [
    config.secretsDir,
    config.runDir,
    "/var/lib/iris-vault",
    "/private/var/lib/iris-vault",
    "/var/run/iris-vault",
    "/private/var/run/iris-vault",
    path.join(home, ".toolkit", "browser"),
    // The mc daemon behind this socket holds the live tsmc bridge token.
    path.join(home, ".toolkit", "mc"),
    // These daemons are signed in as the Storm bot and as Jerred.
    path.join(home, ".toolkit", "discord"),
    path.join(home, "Library", "Keychains"),
    path.join(home, "Library", "Messages"),
    path.join(home, "Library", "Mail"),
    path.join(home, "Library", "Group Containers", "2BUA8C4S2C.com.1password"),
    path.join(home, ".ssh"),
    path.join(home, ".config", "op"),
    path.join(home, ".aws"),
  ];
}

/**
 * Hardened inline macOS Seatbelt profile passed via `sandbox-exec -p` (never
 * written to a sandbox-writable `.sb` file). Uses deny-default file writes,
 * explicit read/write/Unix-socket denies for both `/var` and `/private/var`
 * vault, browser & mc paths, loopback service port blocks, and `process-info*` isolation.
 */
export async function buildSeatbeltProfile(
  config: IrisDaemonConfig,
  sessionDir?: string,
): Promise<string> {
  const home = os.homedir();
  const writeAllowRaw = buildWriteAllowSubpaths(home, config, sessionDir);
  const writeAllowRules: string[] = [];
  for (const dir of writeAllowRaw) {
    for (const alias of await resolvePathAliases(dir)) {
      writeAllowRules.push(
        `(allow file-write* (subpath "${escapeSb(alias)}"))`,
      );
    }
  }
  const memoryLiteral = escapeSb(path.join(config.irisHome, "MEMORY.md"));
  const readDenyRules: string[] = [];
  for (const dir of buildReadDenySubpaths(home, config)) {
    for (const alias of await resolvePathAliases(dir)) {
      const esc = escapeSb(alias);
      readDenyRules.push(
        `(deny file-read* (subpath "${esc}"))`,
        `(deny file-write* (subpath "${esc}"))`,
      );
    }
  }
  const brokerAliases = await resolvePathAliases(config.brokerSocketPath);
  const daemonSockDirs = [
    ...(await resolvePathAliases(path.join(home, ".toolkit", "browser"))),
    ...(await resolvePathAliases(path.join(home, ".toolkit", "mc"))),
    ...(await resolvePathAliases(path.join(home, ".toolkit", "discord"))),
  ];

  return [
    "(version 1)",
    "(allow default)",
    ";; Deny-default file writes: only workspace, active session outputs/context, temp, and caches",
    "(deny file-write*)",
    '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (subpath "/dev/fd"))',
    `(allow file-write* (literal "${memoryLiteral}"))`,
    ...writeAllowRules,
    ";; Kernel-block vault, secrets, browser and mc daemon dirs, keychains, SSH, 1P, Mail/Messages",
    ...readDenyRules,
    ";; Block direct Unix socket access to iris-vault, browser and mc daemons, and tailscaled",
    '(deny network-outbound (remote unix-socket (subpath "/var/run/iris-vault")))',
    '(deny network-outbound (remote unix-socket (subpath "/private/var/run/iris-vault")))',
    '(deny network-outbound (remote unix-socket (literal "/var/run/tailscaled.socket")))',
    '(deny network-outbound (remote unix-socket (literal "/private/var/run/tailscaled.socket")))',
    ...daemonSockDirs.map(
      (d) =>
        `(deny network-outbound (remote unix-socket (subpath "${escapeSb(d)}")))`,
    ),
    ...brokerAliases.map(
      (b) =>
        `(allow network-outbound (remote unix-socket (literal "${escapeSb(b)}")))`,
    ),
    ";; Block direct loopback access to Iris daemon, KVM proxy, and Vault ports",
    '(deny network-outbound (remote ip "localhost:8443"))',
    '(deny network-outbound (remote ip "localhost:8444"))',
    '(deny network-outbound (remote ip "localhost:8445"))',
    ";; Block inspecting sibling process argv/env (ps eww)",
    "(deny process-info* (target others))",
    ";; Block Messages/Mail/1Password/AppleEvents/LaunchServices/pasteboard Mach lookups",
    "(deny mach-lookup",
    '  (global-name "com.apple.Messages")',
    '  (global-name "com.apple.mail")',
    '  (global-name "com.apple.systemevents")',
    '  (global-name "com.apple.pasteboard.1")',
    '  (global-name "com.apple.coreservices.launchservicesd")',
    '  (global-name-prefix "com.agilebits.onepassword"))',
    "",
  ].join("\n");
}

function buildSanitizedEnv(
  config: IrisDaemonConfig,
  options: ExecOptions,
  runtimePaths: {
    readonly bashBin: string;
    readonly gnuDirs: readonly string[];
  },
  resolvedSessionDir: string | undefined,
): Record<string, string> {
  const home = os.homedir();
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
    MISE_QUIET: "1",
    UV_NO_PROGRESS: "1",
    LIGHTPANDA_DISABLE_TELEMETRY: "true",
    AGENT_KEY: "iris:jobs",
    AGENT_KIND: "agent",
    AGENT_NAME: "Iris",
    IRIS_HOME: config.irisHome,
    IRIS_BROKER_SOCK: config.brokerSocketPath,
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
  private readonly config: IrisDaemonConfig;
  private runtimePaths: {
    readonly bashBin: string;
    readonly gnuDirs: readonly string[];
  } | null = null;

  constructor(config: IrisDaemonConfig) {
    this.config = config;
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
    return this.execArgv([bashBin, "-c", command], options);
  }

  async execArgv(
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
    const cwd = options.cwd ?? scratchDir ?? this.config.workspaceDir;
    const env = buildSanitizedEnv(
      this.config,
      options,
      runtimePaths,
      resolvedSessionDir,
    );
    const sandboxPrefix =
      process.platform === "darwin"
        ? [
            "/usr/bin/sandbox-exec",
            "-p",
            await buildSeatbeltProfile(this.config, resolvedSessionDir),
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

    return runManagedProcess({
      argv: [...sandboxPrefix, ...innerArgv],
      cwd,
      env,
      timeoutMs,
      ...(options.signal === undefined ? {} : { signal: options.signal }),
      ...(options.onChunk === undefined ? {} : { onChunk: options.onChunk }),
    });
  }
}
