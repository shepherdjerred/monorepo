import path from "node:path";
import {
  resolveCredentialValues,
  withoutServiceAccountToken,
} from "#lib/credentials.ts";
import type { CredentialDeps } from "#lib/credentials.ts";
import {
  findNativeTurboBinary,
  isMonorepoCheckout,
} from "./turbo-workspace.ts";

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

/** Only explicitly targeted Storm builds need the extra read-only credential. */
async function attachGradleReader(
  args: readonly string[],
  env: PreparedTurboInvocation["env"],
  options: TurboBrokerOptions,
): Promise<boolean> {
  const storm = "@shepherdjerred/the-storm";
  if (
    !turboCacheUsesRemote(env["TURBO_CACHE"]) ||
    Object.keys(env).some((key) => key.startsWith("GRADLE_BUILD_CACHE_")) ||
    (readFlagValue(args, "--env-mode") ?? env["TURBO_ENV_MODE"]) === "loose" ||
    (readFlagValue(args, "--filter") !== storm &&
      !argsBeforeBoundary(args).some((arg) => arg.startsWith(`${storm}#`)))
  )
    return false;
  const key = "GRADLE_BUILD_CACHE_READER";
  try {
    const resolve = options.resolveCredentials ?? resolveCredentialValues;
    const resolved = await resolve([key], options.credentialDeps);
    env[key] = resolved[key];
    return true;
  } catch {
    (options.warn ?? console.error)(
      "toolkit turbo: Gradle reader unavailable, using local Gradle cache",
    );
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

  let usedBrokeredCredentials = false;
  if (await shouldBrokerRemoteCache(args, env, effectiveCwd)) {
    usedBrokeredCredentials = await attachRemoteCredentials(env, options);
    usedBrokeredCredentials =
      (await attachGradleReader(args, env, options)) || usedBrokeredCredentials;
  }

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
