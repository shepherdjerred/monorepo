import { fileURLToPath } from "node:url";

export type CommandProbeResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

export type CommandProbe = (
  command: readonly string[],
  env?: Readonly<Record<string, string | undefined>>,
) => Promise<CommandProbeResult>;

export type MiseCheckResult =
  | {
      readonly status: "not-wsl" | "ok";
      readonly isWsl: boolean;
      readonly misePath?: string;
      readonly detail: string;
    }
  | {
      readonly status: "missing" | "incompatible";
      readonly isWsl: boolean;
      readonly misePath?: string;
      readonly detail: string;
      readonly remediation: string;
    };

export type DesktopMiseDeps = {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly procVersion?: string;
  readonly which?: (executable: string) => string | null;
  readonly runCommand?: CommandProbe;
};

const PROBE_TIMEOUT_MS = 10_000;
const REPO_ROOT = new URL("../../../", import.meta.url);
const MISE_ENV_KEYS = [
  "MISE_DATA_DIR",
  "MISE_CACHE_DIR",
  "MISE_CONFIG_DIR",
  "XDG_DATA_HOME",
] as const;
const MISE_VERSION = /^v?(\d{4}\.\d+\.\d+)(?:\s|$)/u;
const MISE_BOOTSTRAP_PIN = /^MISE_BOOTSTRAP_VERSION="v(\d{4}\.\d+\.\d+)"$/mu;

export async function defaultRunCommand(
  command: readonly string[],
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<CommandProbeResult> {
  const child = Bun.spawn([...command], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...env, GITHUB_DOWNLOAD_TOKEN: undefined },
    windowsHide: true,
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

function findIncompatibleWslMiseEnv(
  env: Readonly<Record<string, string | undefined>>,
  misePath: string,
): MiseCheckResult | undefined {
  for (const key of MISE_ENV_KEYS) {
    const val = env[key]?.trim();
    if (val !== undefined && val !== "" && isWindowsStylePath(val)) {
      return {
        status: "incompatible",
        isWsl: true,
        misePath,
        detail: `WSL environment variable ${key} points to a Windows path (${val}).`,
        remediation: `Unset ${key} or point it to a Linux filesystem path inside WSL.`,
      };
    }
  }
  return undefined;
}

async function checkMiseLockfile(
  misePath: string,
  isWsl: boolean,
  runCommand: CommandProbe,
  env: Readonly<Record<string, string | undefined>>,
): Promise<MiseCheckResult> {
  const toolchain = await Bun.file(
    new URL("ci/scripts/toolchain.sh", REPO_ROOT),
  ).text();
  const minimum = MISE_BOOTSTRAP_PIN.exec(toolchain)?.[1];
  if (minimum === undefined) {
    throw new Error(
      "No Mise bootstrap version found in ci/scripts/toolchain.sh.",
    );
  }
  const remediation = `Install Mise ${minimum} or later and retry from the repository root.`;

  try {
    const version = await runCommand([misePath, "--version"]);
    const installed = MISE_VERSION.exec(version.stdout.trim())?.[1];
    if (
      installed === undefined ||
      version.exitCode !== 0 ||
      new Intl.Collator("en", { numeric: true }).compare(installed, minimum) < 0
    ) {
      return {
        status: "incompatible",
        isWsl,
        misePath,
        detail: `Mise ${installed ?? "version unavailable"} did not meet the repository minimum (${minimum}).`,
        remediation,
      };
    }
    const lock = await runCommand(
      [
        misePath,
        "-C",
        fileURLToPath(REPO_ROOT),
        "--locked",
        "ls",
        "--current",
        "--project",
        "--no-header",
        "bun",
      ],
      { ...env, MISE_OFFLINE: "1" },
    );
    if (lock.exitCode === 0 && lock.stdout.trim() !== "") {
      return {
        status: "ok",
        isWsl,
        misePath,
        detail: `Mise ${installed} read the repository's locked Bun selection without installing tools.`,
      };
    }
  } catch {
    // Use fixed diagnostics because subprocess errors can contain environment values.
  }
  return {
    status: "incompatible",
    isWsl,
    misePath,
    detail: "Mise could not read the repository's locked Bun selection.",
    remediation,
  };
}

export async function checkDesktopMiseCompatibility(
  deps: DesktopMiseDeps = {},
): Promise<MiseCheckResult> {
  const env = deps.env ?? Bun.env;
  const platform = deps.platform ?? process.platform;
  const procVersion = await readLinuxProcVersion(platform, deps.procVersion);
  const isWsl = isWslHost(platform, env, procVersion);
  if (platform !== "win32" && !isWsl) {
    return {
      status: "not-wsl",
      isWsl: false,
      detail: "This check applies to Windows and WSL.",
    };
  }

  const which = deps.which ?? ((exe: string) => Bun.which(exe));
  const misePath = which("mise");
  if (misePath === null) {
    return {
      status: "missing",
      isWsl,
      detail: "Mise was not found on PATH.",
      remediation: isWsl
        ? "Install Linux Mise inside WSL (for example ~/.local/bin/mise) and ensure it is on PATH."
        : "Install Windows Mise and ensure it is on PATH in PowerShell.",
    };
  }

  const normalized = misePath.trim();
  if (
    isWsl &&
    (isWindowsStylePath(normalized) || /\.exe$/iu.test(normalized))
  ) {
    return {
      status: "incompatible",
      isWsl,
      misePath: normalized,
      detail: `WSL resolved Windows Mise (${normalized}) instead of a Linux Mise binary.`,
      remediation:
        "Install Linux Mise inside WSL and place its bin directory ahead of /mnt/c entries in PATH.",
    };
  }

  if (isWsl) {
    const envProblem = findIncompatibleWslMiseEnv(env, normalized);
    if (envProblem !== undefined) return envProblem;
  }

  return checkMiseLockfile(
    normalized,
    isWsl,
    deps.runCommand ?? defaultRunCommand,
    env,
  );
}
