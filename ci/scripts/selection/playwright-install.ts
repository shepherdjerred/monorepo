import { tmpdir } from "node:os";
import path from "node:path";
import { mkdtemp, rm } from "node:fs/promises";

export type BunInstallMode = "local" | "shared";

export function resolveBunInstallMode(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform,
): BunInstallMode {
  const mode = env["BUN_INSTALL_LOCK_MODE"]?.trim();
  if (mode === "shared") {
    if (platform === "win32") {
      throw new Error(
        "BUN_INSTALL_LOCK_MODE=shared requires Linux flock and is not supported on win32",
      );
    }
    return "shared";
  }
  if (
    mode === "local" ||
    (platform === "win32" && (mode === undefined || mode === ""))
  ) {
    return "local";
  }
  throw new Error(
    `BUN_INSTALL_LOCK_MODE must be shared or local, got ${mode ?? "(unset)"}`,
  );
}

export function bunInstallBackendArgs(
  env: Readonly<Record<string, string | undefined>>,
): string[] {
  const backend = env["CI_BUN_INSTALL_BACKEND"]?.trim();
  if (backend === undefined || backend === "") return [];
  if (backend === "copyfile") return ["--backend=copyfile"];
  throw new Error(`Unsupported CI Bun install backend: ${backend}`);
}

export function buildLocalInstallEnv(
  env: Readonly<Record<string, string | undefined>>,
  ephemeralXdgCacheHome: string,
): Record<string, string | undefined> {
  const priorXdgCacheHome = env["XDG_CACHE_HOME"]?.trim();
  const bunInstallCacheDir = env["BUN_INSTALL_CACHE_DIR"]?.trim();
  const bunInstall = env["BUN_INSTALL"]?.trim();
  const hasBunInstallCacheDir =
    bunInstallCacheDir !== undefined && bunInstallCacheDir !== "";
  const hasBunInstall = bunInstall !== undefined && bunInstall !== "";
  const hasPriorXdg =
    priorXdgCacheHome !== undefined && priorXdgCacheHome !== "";
  const nextEnv: Record<string, string | undefined> = {
    ...env,
    XDG_CACHE_HOME: ephemeralXdgCacheHome,
  };
  if (!hasBunInstallCacheDir && !hasBunInstall && hasPriorXdg) {
    nextEnv["BUN_INSTALL_CACHE_DIR"] = path.join(
      priorXdgCacheHome,
      ".bun",
      "install",
      "cache",
    );
  }
  return nextEnv;
}

export type RunPlaywrightInstallDeps = {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly tmpRoot?: string;
  readonly mkdtempFn?: (prefix: string) => Promise<string>;
  readonly rmFn?: (dir: string) => Promise<void>;
  readonly spawnFn?: (
    command: readonly string[],
    env: Readonly<Record<string, string | undefined>>,
  ) => Promise<number>;
  readonly logFn?: (line: string) => void;
  readonly nowFn?: () => number;
};

async function runCommand(
  command: readonly string[],
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<number> {
  const child = Bun.spawn([...command], {
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
    env,
    windowsHide: true,
  });
  return child.exited;
}

export async function runPlaywrightInstall(
  installFilters: ReadonlySet<string>,
  deps: RunPlaywrightInstallDeps = {},
): Promise<number> {
  const env = deps.env ?? Bun.env;
  const platform = deps.platform ?? process.platform;
  const spawnFn = deps.spawnFn ?? runCommand;
  const baseArgs = [
    "--frozen-lockfile",
    ...[...installFilters].flatMap((name) => ["--filter", name]),
  ];

  const mode = resolveBunInstallMode(env, platform);
  if (mode === "shared") {
    return spawnFn(["ci/scripts/bun-install.sh", ...baseArgs], env);
  }

  const cacheLockFile = env["BUN_CACHE_LOCK_FILE"]?.trim();
  if (cacheLockFile !== undefined && cacheLockFile !== "") {
    throw new Error("local Bun installs must not inherit BUN_CACHE_LOCK_FILE");
  }

  const backendArgs = bunInstallBackendArgs(env);
  const mkdtempFn = deps.mkdtempFn ?? ((prefix: string) => mkdtemp(prefix));
  const rmFn =
    deps.rmFn ?? ((dir: string) => rm(dir, { recursive: true, force: true }));
  const logFn = deps.logFn ?? console.log;
  const nowFn = deps.nowFn ?? Date.now;
  const tmpRoot = deps.tmpRoot ?? tmpdir();

  const startedMs = nowFn();
  const ephemeralXdgCacheHome = await mkdtempFn(
    path.join(tmpRoot, "bun-install-xdg-"),
  );
  const installEnv = buildLocalInstallEnv(env, ephemeralXdgCacheHome);
  let exitCode = 1;
  try {
    exitCode = await spawnFn(
      ["bun", "install", ...baseArgs, ...backendArgs],
      installEnv,
    );
    return exitCode;
  } finally {
    await rmFn(ephemeralXdgCacheHome);
    const elapsedSeconds = Math.max(
      0,
      Math.floor((nowFn() - startedMs) / 1000),
    );
    logFn(
      `CI_INSTALL_DIAGNOSTIC ${JSON.stringify({
        schemaVersion: 1,
        elapsedSeconds,
        exitCode,
      })}`,
    );
  }
}
