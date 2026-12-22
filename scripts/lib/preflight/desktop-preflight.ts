import {
  checkDesktopMiseCompatibility,
  defaultRunCommand,
  type CommandProbeResult,
  type DesktopMiseDeps,
  type MiseCheckResult,
} from "./desktop-mise.ts";
import {
  checkGithubDownloadCredentials,
  type GithubDownloadDeps,
  type GithubDownloadResult,
} from "./github-download-credentials.ts";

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
  readonly mise: MiseCheckResult;
  readonly credentials: GithubDownloadResult;
  readonly dockerTransport: DockerTransportCheckResult;
};

export type DesktopPreflightDeps = GithubDownloadDeps & DesktopMiseDeps;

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
  const [mise, credentials, dockerTransport] = await Promise.all([
    checkDesktopMiseCompatibility(deps),
    checkGithubDownloadCredentials(deps),
    checkDockerTransport(deps),
  ]);
  return { mise, credentials, dockerTransport };
}

if (import.meta.main) {
  const report = await runDesktopPreflight();
  const checks = Object.entries(report);
  for (const [check, result] of checks) {
    console.log(`${check} [${result.status}] ${result.detail}`);
    if ("remediation" in result) console.log(`  ${result.remediation}`);
  }
  if (report.mise.isWsl && report.dockerTransport.status !== "ready") {
    console.log(
      "Run `bun run e2e:affected -- --linux --base <same ref>` from native Windows PowerShell with Docker Desktop and the same checked-out commit.",
    );
  }
  if (checks.some(([, result]) => "remediation" in result))
    process.exitCode = 1;
}
