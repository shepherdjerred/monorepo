import { access, realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  resolveCredentialValues,
  withoutServiceAccountToken,
} from "#lib/credentials.ts";
import type { CredentialDeps } from "#lib/credentials.ts";
import { lookupExecutable } from "#lib/passthrough.ts";

/**
 * `toolkit turbo …` (and multi-call `turbo` / `turbo.exe` shim via
 * `TURBO_BINARY_PATH`): resolve homelab ci-cache remote-cache credentials
 * from toolkit's Keychain / Windows DPAPI cache and exec the real native
 * Turborepo binary with zero plaintext secrets on disk.
 */

export const HOMELAB_TURBO_API = "https://ci-cache.tailnet-1a49.ts.net";
export const HOMELAB_TURBO_TEAM = "monorepo";
export const DEFAULT_TURBO_CACHE_MODE = "local:rw,remote:r";
export const DEFAULT_TURBO_REMOTE_CACHE_TIMEOUT = "8";

const MONOREPO_MARKER = path.join(
  "packages",
  "woodpecker-config-extension",
  "src",
  "pipeline",
  "turbo-cache.ts",
);

const REMOTE_ACCESS_MODES = new Set(["r", "w", "rw", "wr"]);

const CREDENTIAL_FREE_SUBCOMMANDS = new Set([
  "help",
  "bin",
  "login",
  "logout",
  "link",
  "unlink",
  "query",
  "prune",
  "telemetry",
  "ls",
  "boundaries",
  "scan",
  "generate",
  "gen",
  "daemon",
]);

const GLOBAL_VALUE_FLAGS = new Set([
  "--api",
  "--cache",
  "--cache-dir",
  "--cache-workers",
  "--concurrency",
  "--cwd",
  "--env-mode",
  "--filter",
  "--heap",
  "--login",
  "--log-order",
  "--log-prefix",
  "--output-logs",
  "--remote-cache-timeout",
  "--root-turbo-json",
  "--team",
  "--token",
  "--trace",
  "--ui",
  "--verbosity",
]);

function argsBeforeBoundary(args: readonly string[]): readonly string[] {
  const boundary = args.indexOf("--");
  return boundary === -1 ? args : args.slice(0, boundary);
}

function readFlagValue(
  args: readonly string[],
  flag: string,
): string | undefined {
  const candidates = argsBeforeBoundary(args);
  let value: string | undefined;
  for (let index = 0; index < candidates.length; index += 1) {
    const arg = candidates[index];
    if (arg === undefined) continue;
    if (arg === flag) {
      value = candidates[index + 1];
      index += 1;
    } else if (arg.startsWith(`${flag}=`)) {
      value = arg.slice(flag.length + 1);
    }
  }
  return value;
}

/** Whether `execPath` was invoked as a `turbo` / `turbo.exe` multi-call shim. */
export function isTurboBinaryAlias(execPath: string): boolean {
  const base = path.win32.basename(execPath).toLowerCase();
  return base === "turbo" || base === "turbo.exe";
}

function isCredentialFreeFlag(arg: string): boolean {
  return (
    arg === "--help" ||
    arg === "-h" ||
    arg === "--version" ||
    arg === "-v" ||
    arg === "--dry" ||
    arg === "--dry-run" ||
    arg.startsWith("--dry=") ||
    arg.startsWith("--dry-run=")
  );
}

/** Local/metadata invocations that never contact the remote artifact cache. */
export function isCredentialFreeTurboArgs(args: readonly string[]): boolean {
  const candidates = argsBeforeBoundary(args);
  if (candidates.length === 0) return true;
  let subcommand: string | undefined;
  for (let index = 0; index < candidates.length; index += 1) {
    const arg = candidates[index];
    if (arg === undefined) continue;
    if (isCredentialFreeFlag(arg)) return true;
    if (GLOBAL_VALUE_FLAGS.has(arg)) {
      index += 1;
      continue;
    }
    if (subcommand === undefined && !arg.startsWith("-")) {
      subcommand = arg;
    }
  }
  return (
    subcommand !== undefined && CREDENTIAL_FREE_SUBCOMMANDS.has(subcommand)
  );
}

/**
 * Parse a Turborepo `--cache` / `TURBO_CACHE` specification to decide whether
 * remote caching is enabled for reads or writes. When omitted, defaults to true
 * because the broker defaults `TURBO_CACHE` to `local:rw,remote:r`.
 */
export function turboCacheUsesRemote(cacheSpec: string | undefined): boolean {
  if (cacheSpec === undefined || cacheSpec.trim().length === 0) {
    return true;
  }
  for (const part of cacheSpec.split(",")) {
    const trimmed = part.trim();
    if (!trimmed.startsWith("remote:")) continue;
    if (REMOTE_ACCESS_MODES.has(trimmed.slice("remote:".length))) {
      return true;
    }
  }
  return false;
}

/** Whether `apiUrl` points to the homelab ci-cache origin (safe for homelab creds). */
export function isHomelabTurboApi(apiUrl: string | undefined): boolean {
  if (apiUrl === undefined || apiUrl.trim().length === 0) return true;
  try {
    return new URL(apiUrl).origin === new URL(HOMELAB_TURBO_API).origin;
  } catch {
    return false;
  }
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    return info.isFile();
  } catch {
    return false;
  }
}

/** True when `startDir` (or an ancestor) is a checkout of this monorepo. */
export async function isMonorepoCheckout(startDir: string): Promise<boolean> {
  let current = path.resolve(startDir);
  for (;;) {
    if (
      (await pathExists(path.join(current, "turbo.json"))) &&
      (await pathExists(path.join(current, MONOREPO_MARKER)))
    ) {
      return true;
    }
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

function platformBinaryRelativePaths(
  platform: NodeJS.Platform,
  arch: string,
): readonly string[] {
  const turboPlatform =
    platform === "win32"
      ? "windows"
      : platform === "darwin"
        ? "darwin"
        : platform === "linux"
          ? "linux"
          : null;
  if (turboPlatform === null) return [];
  const turboArch = arch === "x64" ? "64" : arch;
  const ext = platform === "win32" ? ".exe" : "";
  const archCandidates =
    turboArch === "arm64" &&
    (turboPlatform === "darwin" || turboPlatform === "windows")
      ? ["arm64", "64"]
      : [turboArch];

  const relativePaths: string[] = [];
  for (const candidateArch of archCandidates) {
    relativePaths.push(
      path.join(
        "@turbo",
        `${turboPlatform}-${candidateArch}`,
        "bin",
        `turbo${ext}`,
      ),
      path.join(
        `turbo-${turboPlatform}-${candidateArch}`,
        "bin",
        `turbo${ext}`,
      ),
    );
  }
  return relativePaths;
}

async function searchRootsForTurboPackage(
  nodeModules: string,
  turboPackage: string,
): Promise<readonly string[]> {
  const roots = [nodeModules];
  try {
    const isolatedNodeModules = path.dirname(await realpath(turboPackage));
    if (isolatedNodeModules !== nodeModules) {
      roots.unshift(isolatedNodeModules);
    }
  } catch {
    // Ignore broken symlink and continue checking standard node_modules.
  }
  return roots;
}

async function findBinaryInNodeModules(
  nodeModules: string,
  relatives: readonly string[],
): Promise<string | null> {
  const turboPackage = path.join(nodeModules, "turbo");
  if (!(await pathExists(path.join(turboPackage, "package.json")))) {
    return null;
  }
  const roots = await searchRootsForTurboPackage(nodeModules, turboPackage);
  for (const root of roots) {
    for (const rel of relatives) {
      const candidate = path.join(root, rel);
      if (await isRegularFile(candidate)) return candidate;
    }
  }
  return null;
}

/**
 * Locate the real platform-native Rust `turbo` binary for `startDir`,
 * checking the workspace's installed `node_modules` first (including Bun's
 * isolated `.bun/` store via `realpath`), then falling back to PATH with
 * shim and `node_modules/.bin` directories removed.
 */
export async function findNativeTurboBinary(options: {
  readonly startDir: string;
  readonly pathEnv?: string | undefined;
  readonly home?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly arch?: string | undefined;
}): Promise<string | null> {
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const relatives = platformBinaryRelativePaths(platform, arch);

  let current = path.resolve(options.startDir);
  for (;;) {
    const found = await findBinaryInNodeModules(
      path.join(current, "node_modules"),
      relatives,
    );
    if (found !== null) return found;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  return lookupExecutable("turbo", options.pathEnv, options.home);
}

function hasNonEmpty(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): boolean {
  const value = env[key];
  return value !== undefined && value.length > 0;
}

function applyDefaultRemoteEnv(env: Record<string, string | undefined>): void {
  if (!hasNonEmpty(env, "TURBO_API")) env["TURBO_API"] = HOMELAB_TURBO_API;
  if (!hasNonEmpty(env, "TURBO_TEAM")) env["TURBO_TEAM"] = HOMELAB_TURBO_TEAM;
  if (!hasNonEmpty(env, "TURBO_CACHE")) {
    env["TURBO_CACHE"] = DEFAULT_TURBO_CACHE_MODE;
  }
  if (!hasNonEmpty(env, "TURBO_REMOTE_CACHE_TIMEOUT")) {
    env["TURBO_REMOTE_CACHE_TIMEOUT"] = DEFAULT_TURBO_REMOTE_CACHE_TIMEOUT;
  }
}

export type TurboBrokerOptions = {
  readonly cwd?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly arch?: string | undefined;
  readonly credentialDeps?: CredentialDeps | undefined;
  readonly resolveCredentials?: (
    names: readonly string[],
    deps?: CredentialDeps,
  ) => Promise<Record<string, string>>;
  readonly warn?: (message: string) => void;
};

export type PreparedTurboInvocation = {
  readonly executable: string;
  readonly args: readonly string[];
  readonly env: Record<string, string | undefined>;
  readonly usedBrokeredCredentials: boolean;
};

async function shouldBrokerRemoteCache(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  effectiveCwd: string,
): Promise<boolean> {
  const explicitApi = readFlagValue(args, "--api") ?? env["TURBO_API"];
  const explicitToken = readFlagValue(args, "--token");
  const effectiveCacheSpec =
    readFlagValue(args, "--cache") ?? env["TURBO_CACHE"];
  if (
    explicitToken !== undefined ||
    isCredentialFreeTurboArgs(args) ||
    !turboCacheUsesRemote(effectiveCacheSpec) ||
    !isHomelabTurboApi(explicitApi)
  ) {
    return false;
  }
  return isMonorepoCheckout(effectiveCwd);
}

async function attachRemoteCredentials(
  env: Record<string, string | undefined>,
  options: TurboBrokerOptions,
): Promise<boolean> {
  const missing: string[] = [];
  if (!hasNonEmpty(env, "TURBO_TOKEN")) missing.push("TURBO_TOKEN");
  if (!hasNonEmpty(env, "TURBO_REMOTE_CACHE_SIGNATURE_KEY")) {
    missing.push("TURBO_REMOTE_CACHE_SIGNATURE_KEY");
  }
  if (missing.length === 0) {
    applyDefaultRemoteEnv(env);
    return false;
  }

  const resolver = options.resolveCredentials ?? resolveCredentialValues;
  const warn =
    options.warn ??
    ((message: string) => {
      console.error(message);
    });

  try {
    const resolved = await resolver(missing, options.credentialDeps);
    for (const [key, value] of Object.entries(resolved)) {
      env[key] = value;
    }
    applyDefaultRemoteEnv(env);
    return true;
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    warn(
      `toolkit turbo: remote cache credentials unavailable; falling back to local:rw (${detail})`,
    );
    env["TURBO_CACHE"] = "local:rw";
    return false;
  }
}

export async function prepareTurboInvocation(
  args: readonly string[],
  options: TurboBrokerOptions = {},
): Promise<PreparedTurboInvocation | null> {
  const baseCwd = options.cwd ?? process.cwd();
  const explicitCwd = readFlagValue(args, "--cwd");
  const effectiveCwd =
    explicitCwd === undefined ? baseCwd : path.resolve(baseCwd, explicitCwd);
  const sourceEnv = options.env ?? Bun.env;

  const executable = await findNativeTurboBinary({
    startDir: effectiveCwd,
    pathEnv: sourceEnv["PATH"] ?? sourceEnv["Path"],
    home: sourceEnv["HOME"] ?? sourceEnv["USERPROFILE"],
    platform: options.platform ?? process.platform,
    arch: options.arch ?? process.arch,
  });
  if (executable === null) return null;

  const env = withoutServiceAccountToken(sourceEnv);
  delete env["TURBO_BINARY_PATH"];
  delete env["__TURBO_WINDOWS_CTRL_C_FD"];

  const usedBrokeredCredentials = (await shouldBrokerRemoteCache(
    args,
    env,
    effectiveCwd,
  ))
    ? await attachRemoteCredentials(env, options)
    : false;

  return {
    executable,
    args: [...args],
    env,
    usedBrokeredCredentials,
  };
}

export async function runTurbo(
  args: readonly string[],
  options: TurboBrokerOptions = {},
): Promise<number> {
  const invocation = await prepareTurboInvocation(args, options);
  if (invocation === null) {
    console.error("toolkit: required native turbo binary not found");
    return 127;
  }

  const platform = options.platform ?? process.platform;
  if (platform !== "win32" && process.execve !== undefined) {
    return process.execve(
      invocation.executable,
      ["turbo", ...invocation.args],
      invocation.env,
    );
  }

  const child = Bun.spawn([invocation.executable, ...invocation.args], {
    env: invocation.env,
    stdio: ["inherit", "inherit", "inherit"],
    windowsHide: true,
  });
  return child.exited;
}
