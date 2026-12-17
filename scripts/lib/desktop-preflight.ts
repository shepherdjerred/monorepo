export type CommandProbeResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

export type CommandProbe = (
  command: readonly string[],
) => Promise<CommandProbeResult>;

export type WslMiseCheckResult =
  | {
      readonly status: "not-wsl" | "ok";
      readonly isWsl: boolean;
      readonly misePath?: string;
      readonly detail: string;
    }
  | {
      readonly status: "missing" | "incompatible";
      readonly isWsl: true;
      readonly misePath?: string;
      readonly detail: string;
      readonly remediation: string;
    };

export type CredentialCheckResult =
  | {
      readonly status: "ready";
      readonly hasServiceAccountToken: boolean;
      readonly detail: string;
    }
  | {
      readonly status: "binary-missing" | "locked-or-unauthenticated" | "error";
      readonly hasServiceAccountToken: boolean;
      readonly detail: string;
      readonly remediation: string;
    };

export type DockerTransportStatus =
  | "ready"
  | "binary-missing"
  | "pipe-or-socket-refused"
  | "daemon-stopped";

export type DockerTransportCheckResult =
  | {
      readonly status: "ready";
      readonly serverVersion: string;
      readonly detail: string;
    }
  | {
      readonly status: Exclude<DockerTransportStatus, "ready">;
      readonly detail: string;
      readonly remediation: string;
    };

export type DesktopPreflightReport = {
  readonly wslMise: WslMiseCheckResult;
  readonly credentials: CredentialCheckResult;
  readonly dockerTransport: DockerTransportCheckResult;
};

export type DesktopPreflightDeps = {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly procVersion?: string;
  readonly which?: (executable: string) => string | null;
  readonly runCommand?: CommandProbe;
};

const PROBE_TIMEOUT_MS = 10_000;

async function defaultRunCommand(
  command: readonly string[],
): Promise<CommandProbeResult> {
  const child = Bun.spawn([...command], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: Bun.env,
  });
  const state = { timedOut: false };
  const timer = setTimeout(() => {
    state.timedOut = true;
    child.kill();
  }, PROBE_TIMEOUT_MS);
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return state.timedOut
      ? {
          exitCode: 124,
          stdout,
          stderr:
            stderr ||
            `${command[0] ?? "command"} timed out after ${PROBE_TIMEOUT_MS.toString()}ms`,
        }
      : { exitCode, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
}

export async function readLinuxProcVersion(
  platform: NodeJS.Platform,
  override?: string,
): Promise<string> {
  if (override !== undefined) return override;
  if (platform !== "linux") return "";
  try {
    return await Bun.file("/proc/version").text();
  } catch {
    return "";
  }
}

function isWindowsStylePath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/u.test(value) || /^\/mnt\/[a-z]\//iu.test(value);
}

export function isWslHost(
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string | undefined>>,
  procVersion: string,
): boolean {
  if (platform !== "linux") return false;
  const distro = env["WSL_DISTRO_NAME"]?.trim() ?? "";
  const interop = env["WSL_INTEROP"]?.trim() ?? "";
  return distro !== "" || interop !== "" || /microsoft|wsl/iu.test(procVersion);
}

const MISE_ENV_KEYS = [
  "MISE_DATA_DIR",
  "MISE_CACHE_DIR",
  "MISE_CONFIG_DIR",
  "XDG_DATA_HOME",
] as const;

export async function checkWslMiseCompatibility(
  deps: DesktopPreflightDeps = {},
): Promise<WslMiseCheckResult> {
  const env = deps.env ?? Bun.env;
  const platform = deps.platform ?? process.platform;
  const procVersion = await readLinuxProcVersion(platform, deps.procVersion);
  if (!isWslHost(platform, env, procVersion)) {
    return {
      status: "not-wsl",
      isWsl: false,
      detail: "Not running inside WSL.",
    };
  }

  const which = deps.which ?? ((exe: string) => Bun.which(exe));
  const misePath = which("mise");
  if (misePath === null) {
    return {
      status: "missing",
      isWsl: true,
      detail: "mise was not found on PATH inside WSL.",
      remediation:
        "Install Linux mise inside WSL (for example ~/.local/bin/mise) and ensure it is on PATH.",
    };
  }

  const normalized = misePath.trim();
  if (isWindowsStylePath(normalized) || /\.exe$/iu.test(normalized)) {
    return {
      status: "incompatible",
      isWsl: true,
      misePath: normalized,
      detail: `WSL resolved Windows mise (${normalized}) instead of a Linux mise binary.`,
      remediation:
        "Install Linux mise inside WSL and place its bin directory ahead of /mnt/c entries in PATH.",
    };
  }

  for (const key of MISE_ENV_KEYS) {
    const val = env[key]?.trim();
    if (val !== undefined && val !== "" && isWindowsStylePath(val)) {
      return {
        status: "incompatible",
        isWsl: true,
        misePath: normalized,
        detail: `WSL environment variable ${key} points to a Windows path (${val}).`,
        remediation: `Unset ${key} or point it to a Linux filesystem path inside WSL.`,
      };
    }
  }

  return {
    status: "ok",
    isWsl: true,
    misePath: normalized,
    detail: `Linux mise active in WSL (${normalized}).`,
  };
}

function scrubPotentialSecrets(text: string): string {
  return text
    .replaceAll(/\bops_[\w.-]+\b/gu, "[REDACTED_TOKEN]")
    .replaceAll(/\bBearer\s+[\w.-]+\b/giu, "Bearer [REDACTED]");
}

/**
 * Probes 1Password CLI readiness by running an actual vault-list read directly
 * instead of `op whoami` (which can report false on Desktop-authorized hosts)
 * and never logs or returns any credential value.
 */
export async function checkWorkstationCredentials(
  deps: DesktopPreflightDeps = {},
): Promise<CredentialCheckResult> {
  const env = deps.env ?? Bun.env;
  const which = deps.which ?? ((exe: string) => Bun.which(exe));
  const runCommand = deps.runCommand ?? defaultRunCommand;
  const hasServiceAccountToken =
    (env["OP_SERVICE_ACCOUNT_TOKEN"]?.trim() ?? "") !== "";

  if (which("op") === null) {
    return {
      status: "binary-missing",
      hasServiceAccountToken,
      detail: "1Password CLI (op) was not found on PATH.",
      remediation:
        "Install 1Password CLI (`op`) or expose it on PATH before running credentialed commands.",
    };
  }

  let result: CommandProbeResult;
  try {
    result = await runCommand(["op", "vault", "list", "--format=json"]);
  } catch (error: unknown) {
    const reason = scrubPotentialSecrets(
      error instanceof Error ? error.message : String(error),
    );
    return {
      status: "error",
      hasServiceAccountToken,
      detail: `Failed to execute \`op vault list\`: ${reason}`,
      remediation:
        "Ensure 1Password CLI is executable and desktop integration or service-account auth is configured.",
    };
  }

  if (result.exitCode === 0) {
    return {
      status: "ready",
      hasServiceAccountToken,
      detail: hasServiceAccountToken
        ? "1Password CLI vault probe succeeded (service account configured)."
        : "1Password CLI vault probe succeeded.",
    };
  }

  const sanitizedStderr = scrubPotentialSecrets(result.stderr.trim());
  if (
    /not signed in|sign in|locked|authorization|unauthorized|session expired|401|account is not signed in/iu.test(
      sanitizedStderr,
    )
  ) {
    return {
      status: "locked-or-unauthenticated",
      hasServiceAccountToken,
      detail: `1Password CLI probe is locked or unauthenticated: ${sanitizedStderr || `exit ${result.exitCode.toString()}`}`,
      remediation:
        "Unlock the 1Password desktop app (or verify OP_SERVICE_ACCOUNT_TOKEN / `op signin`) and retry.",
    };
  }

  return {
    status: "error",
    hasServiceAccountToken,
    detail: `1Password CLI probe exited ${result.exitCode.toString()}: ${sanitizedStderr || "unknown error"}`,
    remediation:
      "Check 1Password CLI configuration and retry `op vault list --format=json`.",
  };
}

function classifyDockerFailure(
  stderr: string,
  exitCode: number,
  dockerHost: string | undefined,
): Exclude<DockerTransportCheckResult, { status: "ready" }> {
  const trimmed = stderr.trim();
  const hostSuffix =
    dockerHost === undefined || dockerHost === ""
      ? ""
      : ` (DOCKER_HOST=${dockerHost})`;

  if (
    /econnrefused|connection refused|permission denied|access is denied|eacces|eperm/iu.test(
      trimmed,
    )
  ) {
    return {
      status: "pipe-or-socket-refused",
      detail: `Docker transport refused connection${hostSuffix}: ${trimmed}`,
      remediation:
        "Verify Docker socket/named-pipe permissions and DOCKER_HOST, or ensure the Docker service accepts connections from this shell.",
    };
  }

  if (
    /is the docker daemon running|docker desktop is not running|daemon is not running|engine is stopped|docker daemon stopped|503 service unavailable/iu.test(
      trimmed,
    )
  ) {
    return {
      status: "daemon-stopped",
      detail: `Docker daemon is not running${hostSuffix}: ${trimmed}`,
      remediation:
        "Start Docker Desktop (or the local dockerd daemon) and wait until `docker version` succeeds.",
    };
  }

  if (
    /open \/\/\.\/pipe\/|npipe:\/\/|dial unix|dial tcp|connect: no such file or directory/iu.test(
      trimmed,
    )
  ) {
    return {
      status: "pipe-or-socket-refused",
      detail: `Docker transport endpoint is unreachable${hostSuffix}: ${trimmed}`,
      remediation:
        "Start Docker Desktop so its named pipe/socket is created, or check DOCKER_HOST.",
    };
  }

  return {
    status: "daemon-stopped",
    detail: `Docker daemon check failed with exit ${exitCode.toString()}${hostSuffix}${trimmed === "" ? "" : `: ${trimmed}`}`,
    remediation:
      "Start Docker Desktop (or the local dockerd daemon) and verify `docker version` succeeds.",
  };
}

function isMissingBinaryError(error: unknown): boolean {
  if (error instanceof Error) {
    if ("code" in error && error.code === "ENOENT") return true;
    if (/enoent|not found|cannot find the file/iu.test(error.message)) {
      return true;
    }
  }
  return false;
}

export async function checkDockerTransport(
  deps: DesktopPreflightDeps = {},
): Promise<DockerTransportCheckResult> {
  const env = deps.env ?? Bun.env;
  const which = deps.which ?? ((exe: string) => Bun.which(exe));
  const runCommand = deps.runCommand ?? defaultRunCommand;
  const dockerHost = env["DOCKER_HOST"]?.trim();

  if (which("docker") === null) {
    return {
      status: "binary-missing",
      detail: "docker executable was not found on PATH.",
      remediation:
        "Install Docker Desktop (or Docker CLI) and ensure `docker` is on PATH.",
    };
  }

  let result: CommandProbeResult;
  try {
    result = await runCommand([
      "docker",
      "version",
      "--format",
      "{{.Server.Version}}",
    ]);
  } catch (error: unknown) {
    if (isMissingBinaryError(error)) {
      return {
        status: "binary-missing",
        detail: "docker executable could not be launched (ENOENT).",
        remediation:
          "Install Docker Desktop (or Docker CLI) and ensure `docker` is on PATH.",
      };
    }
    const reason = error instanceof Error ? error.message : String(error);
    return classifyDockerFailure(reason, 1, dockerHost);
  }

  if (result.exitCode === 0) {
    const version = result.stdout.trim();
    return {
      status: "ready",
      serverVersion: version,
      detail: `Docker daemon reachable (server ${version || "unknown"}).`,
    };
  }

  return classifyDockerFailure(result.stderr, result.exitCode, dockerHost);
}

export function formatDockerTransportError(
  result: Exclude<DockerTransportCheckResult, { status: "ready" }>,
  context = "--linux needs Docker",
): string {
  return `${context} [${result.status}]: ${result.detail}\nHint: ${result.remediation}`;
}

export async function runDesktopPreflight(
  deps: DesktopPreflightDeps = {},
): Promise<DesktopPreflightReport> {
  const [wslMise, credentials, dockerTransport] = await Promise.all([
    checkWslMiseCompatibility(deps),
    checkWorkstationCredentials(deps),
    checkDockerTransport(deps),
  ]);
  return { wslMise, credentials, dockerTransport };
}
