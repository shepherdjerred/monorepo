import { mkdtemp } from "node:fs/promises";
import os, { tmpdir } from "node:os";
import path from "node:path";
import {
  protectArgoTokenDefault,
  withoutHelpCredentials,
} from "./argocd-options.ts";
import { isArgoHelpCommand } from "./argocd-metadata.ts";
import { defaultGrafanaOrigin, hasNonAgentGcxOutput } from "./gcx-options.ts";
import { createPassthroughRegistry } from "./passthrough/registry.ts";
import type {
  DefaultArgument,
  DefaultEnvironment,
  PassthroughSpec,
} from "./passthrough/types.ts";
import {
  defaultMiseWhich,
  hasMultilineArg,
  isBatchShimPath,
  unwrapWindowsBatchShim,
  type MiseWhichRunner,
} from "./passthrough/windows.ts";

/**
 * gcx reads its server and token from runtime overrides, so no context or token
 * is written to config or Keychain. Prefer ambient `GRAFANA_URL` before the
 * tailnet default; explicit `--context` or `GRAFANA_SERVER` still wins.
 */
const HOMELAB_GCX_ENVIRONMENT: readonly DefaultEnvironment[] = [
  {
    name: "GRAFANA_SERVER",
    value: defaultGrafanaOrigin,
    overrideFlags: ["--context"],
  },
  { name: "GRAFANA_ORG_ID", value: "1", overrideFlags: ["--context"] },
  {
    name: "GCX_AGENT_MODE",
    value: "false",
    overrideFlags: ["--agent"],
    whenArgs: hasNonAgentGcxOutput,
  },
];

function gcxSpec(prefixArgs?: readonly string[]): PassthroughSpec {
  return {
    executable: "gcx",
    prefixArgs,
    defaultEnvironment: HOMELAB_GCX_ENVIRONMENT,
    credentialEnvironment: [{ name: "GRAFANA_TOKEN", from: "GRAFANA_API_KEY" }],
  };
}

const PASSTHROUGH_REGISTRY = createPassthroughRegistry(gcxSpec);

export type PassthroughInvocation = {
  readonly executable: string;
  readonly args: readonly string[];
  readonly env: Record<string, string | undefined>;
  readonly resolvedExecutable?: string | undefined;
};

function argsBeforeBoundary(args: readonly string[]): readonly string[] {
  const boundary = args.indexOf("--");
  return boundary === -1 ? args : args.slice(0, boundary);
}

/** Exact native metadata invocations that never need brokered credentials. */
export function isCredentialFreePassthrough(
  command: string,
  args: readonly string[],
): boolean {
  if (!PASSTHROUGH_REGISTRY.has(command)) {
    return false;
  }
  // ArgoCD's help command is local regardless of its operands. Help flags on
  // bare command paths are also local; operational payloads retain credentials.
  if (command === "argocd" && isArgoHelpCommand(args)) return true;
  // Inspect the entire invocation: flags in a command payload or after `--`
  // must not turn an operational command into a credential-free dispatch.
  // Plain `argocd version` contacts the server; only the client-only form
  // can bypass credential resolution.
  return args.length === 1
    ? args[0] === "--help" || args[0] === "-h" || args[0] === "--version"
    : command === "argocd" &&
        args.length === 2 &&
        args[0] === "version" &&
        args[1] === "--client";
}

function hasFlag(args: readonly string[], flags: readonly string[]): boolean {
  const candidates = argsBeforeBoundary(args);
  return flags.some((flag) =>
    candidates.some(
      (arg) =>
        arg === flag ||
        arg.startsWith(`${flag}=`) ||
        (flag.startsWith("-") &&
          !flag.startsWith("--") &&
          flag.length === 2 &&
          arg.startsWith(flag) &&
          arg.length > flag.length),
    ),
  );
}

function hasEnvironmentValue(
  env: Record<string, string | undefined>,
  name: string,
): boolean {
  const value = env[name];
  return value !== undefined && value.length > 0;
}

function appendBeforeBoundary(
  args: readonly string[],
  appended: readonly string[],
): string[] {
  if (appended.length === 0) return [...args];
  const boundary = args.indexOf("--");
  return boundary === -1
    ? [...args, ...appended]
    : [...args.slice(0, boundary), ...appended, ...args.slice(boundary)];
}

function shouldIncludeDefaultArg(
  entry: DefaultArgument,
  args: readonly string[],
  environment: Record<string, string | undefined>,
): boolean {
  if (
    entry.whenEnvironment !== undefined &&
    !entry.whenEnvironment(environment)
  ) {
    return false;
  }
  const overriddenByEnvironment = (entry.overrideEnvironment ?? []).some(
    (name) => hasEnvironmentValue(environment, name),
  );
  if (overriddenByEnvironment) return false;
  const skippedForRootFlag =
    args[0] !== undefined &&
    (entry.skipWhenFirstArgumentIs ?? []).includes(args[0]);
  return !skippedForRootFlag && !hasFlag(args, entry.overrideFlags);
}

function selectDefaultArguments(
  spec: PassthroughSpec,
  args: readonly string[],
  environment: Record<string, string | undefined>,
): { prepended: string[]; appended: string[] } {
  const prepended: string[] = [];
  const appended: string[] = [];
  for (const entry of spec.defaultArgs ?? []) {
    if (!shouldIncludeDefaultArg(entry, args, environment)) continue;
    if (entry.position === "append") {
      appended.push(...entry.args);
    } else {
      prepended.push(...entry.args);
    }
  }
  return { prepended, appended };
}

function resolveDefaultEnvironmentValue(
  entry: DefaultEnvironment,
  env: Record<string, string | undefined>,
): string {
  return typeof entry.value === "function" ? entry.value(env) : entry.value;
}

function shouldApplyDefaultEnvironment(
  entry: DefaultEnvironment,
  args: readonly string[],
  environment: Record<string, string | undefined>,
  env: Record<string, string | undefined>,
): boolean {
  if (entry.whenArgs !== undefined && !entry.whenArgs(args)) return false;
  if (
    entry.whenEnvironment !== undefined &&
    !entry.whenEnvironment(environment)
  ) {
    return false;
  }
  const skippedForRootFlag =
    args[0] !== undefined &&
    (entry.skipWhenFirstArgumentIs ?? []).includes(args[0]);
  if (skippedForRootFlag) return false;
  const overriddenByEnvironment = (entry.overrideEnvironment ?? []).some(
    (name) => hasEnvironmentValue(environment, name),
  );
  if (overriddenByEnvironment) return false;
  const overriddenByFlag =
    entry.overrideFlags !== undefined && hasFlag(args, entry.overrideFlags);
  return !overriddenByFlag && !hasEnvironmentValue(env, entry.name);
}

function applySpecEnvironment(
  spec: PassthroughSpec,
  command: string,
  args: readonly string[],
  environment: Record<string, string | undefined>,
): Record<string, string | undefined> {
  const env = { ...environment };
  delete env["OP_SERVICE_ACCOUNT_TOKEN"];
  if (command === "argocd" && isCredentialFreePassthrough(command, args)) {
    delete env["ARGOCD_AUTH_TOKEN"];
  }
  for (const entry of spec.defaultEnvironment ?? []) {
    if (shouldApplyDefaultEnvironment(entry, args, environment, env)) {
      env[entry.name] = resolveDefaultEnvironmentValue(entry, env);
    }
  }
  for (const entry of spec.credentialEnvironment ?? []) {
    const value = env[entry.from];
    if (value !== undefined && !hasEnvironmentValue(env, entry.name)) {
      env[entry.name] = value;
    }
  }
  return env;
}

export function buildPassthroughInvocation(
  command: string,
  args: readonly string[],
  environment: Record<string, string | undefined>,
): PassthroughInvocation | null {
  const spec = PASSTHROUGH_REGISTRY.get(command);
  if (spec === undefined) {
    return null;
  }

  const help = command === "argocd" && isArgoHelpCommand(args);
  const forwardedArgs = help ? withoutHelpCredentials(args) : args;
  const { prepended, appended } = selectDefaultArguments(
    spec,
    args,
    environment,
  );
  const env = applySpecEnvironment(spec, command, args, environment);

  return {
    executable: spec.executable,
    args: [
      ...prepended,
      ...(spec.prefixArgs ?? []),
      ...appendBeforeBoundary(forwardedArgs, appended),
    ],
    env,
  };
}

/** Where chezmoi installs the plain-name shims that call back into toolkit. */
export function shimDirectory(home: string = os.homedir()): string {
  return path.join(home, ".local", "share", "toolkit", "shims");
}

const SHIM_DIRECTORY_SUFFIX = `${path.sep}${path.join(".local", "share", "toolkit", "shims")}`;

function isShimDirectoryEntry(
  entry: string,
  blocked: ReadonlySet<string>,
): boolean {
  const resolved = path.resolve(entry);
  return blocked.has(resolved) || resolved.endsWith(SHIM_DIRECTORY_SUFFIX);
}

/**
 * The PATH toolkit searches for a real vendor binary. It drops the shim
 * directory (a shim would call toolkit again), relative entries, and
 * `node_modules` bin directories that `bun run` and turbo prepend: a
 * dependency's same-named bin must never receive brokered credentials.
 */
export function trustedSearchPath(
  pathValue: string,
  home: string = os.homedir(),
): string {
  const blocked = new Set([shimDirectory(os.homedir()), shimDirectory(home)]);
  return pathValue
    .split(path.delimiter)
    .filter(
      (entry) =>
        path.isAbsolute(entry) &&
        !isShimDirectoryEntry(entry, blocked) &&
        !entry.split(/[/\\]/u).includes("node_modules"),
    )
    .join(path.delimiter);
}

export function lookupExecutable(
  executable: string,
  pathValue: string | undefined,
  home?: string,
): string | null {
  const effectiveHome =
    home !== undefined && home.length > 0 ? home : os.homedir();
  const searchPath = trustedSearchPath(
    pathValue ?? Bun.env["PATH"] ?? "",
    effectiveHome,
  );
  // An empty cwd keeps Bun.which from resolving relative to the caller.
  return Bun.which(executable, { cwd: "/", PATH: searchPath });
}

function resolveExecutable(invocation: PassthroughInvocation): string | null {
  return lookupExecutable(
    invocation.executable,
    invocation.env["PATH"],
    invocation.env["HOME"] ?? Bun.env["HOME"],
  );
}

export type ResolvePassthroughExecutableOptions = {
  readonly cwd?: string | undefined;
  readonly platform?: NodeJS.Platform | undefined;
  readonly runMiseWhich?: MiseWhichRunner | undefined;
};

/**
 * Resolve the native executable path for a passthrough invocation.
 *
 * On Windows, `lookupExecutable` often lands on a `mise` `.cmd`/`.bat` shim,
 * which invokes `cmd.exe` and truncates multiline arguments (e.g. PR bodies) at
 * the first newline. Unwrap `mise` shims via `mise which <executable>` on the
 * trusted search path (honoring `cwd`) so callers spawn the native `.exe`
 * directly.
 */
export async function resolvePassthroughExecutable(
  invocation: PassthroughInvocation,
  options: ResolvePassthroughExecutableOptions = {},
): Promise<string | null> {
  if (invocation.resolvedExecutable !== undefined) {
    return invocation.resolvedExecutable;
  }
  const found = resolveExecutable(invocation);
  if (found === null) {
    return null;
  }
  const platform = options.platform ?? process.platform;
  if (platform !== "win32") {
    return found;
  }
  const effectiveHome = invocation.env["HOME"] ?? Bun.env["HOME"];
  return unwrapWindowsBatchShim({
    found,
    executable: invocation.executable,
    env: invocation.env,
    cwd: options.cwd,
    lookupMise: () =>
      lookupExecutable("mise", invocation.env["PATH"], effectiveHome),
    runMiseWhich:
      options.runMiseWhich ??
      ((misePath, executable, cwd, env) =>
        defaultMiseWhich({
          misePath,
          executable,
          cwd,
          env,
          sanitizePath: withoutShimDirectories,
        })),
  });
}

/**
 * Created in-process: the forwarded PATH belongs to the caller and need not
 * contain coreutils.
 */
function isolatedConfigHome(): Promise<string> {
  return mkdtemp(path.join(tmpdir(), "toolkit-argocd-help-"));
}

function withoutShimDirectories(
  pathValue: string,
  invocationHome: string | undefined,
): string {
  const blocked = new Set([shimDirectory(os.homedir())]);
  if (invocationHome !== undefined && invocationHome.length > 0) {
    blocked.add(shimDirectory(invocationHome));
  }
  return pathValue
    .split(path.delimiter)
    .filter(
      (entry) => entry.length === 0 || !isShimDirectoryEntry(entry, blocked),
    )
    .join(path.delimiter);
}

async function nativeEnvironment(invocation: PassthroughInvocation) {
  const env = { ...invocation.env };
  if (env["PATH"] !== undefined) {
    env["PATH"] = withoutShimDirectories(env["PATH"], invocation.env["HOME"]);
  }
  if (invocation.executable !== "argocd") return env;
  const options = env["ARGOCD_OPTS"] ?? "";
  // ArgoCD's flag default and API client independently read the token. An
  // empty flag default prevents help/usage disclosure while the API client
  // still reads ARGOCD_AUTH_TOKEN; explicit CLI flags retain precedence.
  env["ARGOCD_OPTS"] = protectArgoTokenDefault(options);
  // Help also prints credentials stored in the user's ArgoCD config. On
  // Darwin that file is under $HOME/Library; elsewhere os.UserConfigDir
  // follows XDG_CONFIG_HOME, and the legacy path is $HOME/.argocd. An empty
  // home hides all three. Operational commands keep the real home and token.
  if (isArgoHelpCommand(invocation.args)) {
    const isolated = await isolatedConfigHome();
    env["HOME"] = isolated;
    env["XDG_CONFIG_HOME"] = isolated;
  }
  return env;
}

export async function runPassthrough(
  invocation: PassthroughInvocation,
): Promise<number> {
  const executable = await resolvePassthroughExecutable(invocation);
  if (executable === null) {
    console.error(
      `toolkit: required executable not found: ${invocation.executable}`,
    );
    return 127;
  }

  // Windows has no execve; inherited console handles deliver console signals
  // to the child, and the CLI exits with the child's status.
  if (process.platform === "win32") {
    return spawnPassthroughInvocation(invocation, {
      resolvedExecutable: executable,
    });
  }

  if (process.execve === undefined) {
    throw new Error(
      "toolkit: process replacement is unavailable on this platform",
    );
  }
  return process.execve(
    executable,
    [invocation.executable, ...invocation.args],
    await nativeEnvironment(invocation),
  );
}

/**
 * Run a passthrough child in place without replacing this process.
 *
 * Unlike {@link runPassthrough} (execve, for CLI dispatch), this awaits exit
 * so library callers can react to the code. Both paths keep ArgoCD's token
 * out of its help defaults while preserving native streams.
 */
export async function spawnPassthroughInvocation(
  invocation: PassthroughInvocation,
  options: {
    cwd?: string | undefined;
    stdoutToStderr?: boolean | undefined;
    signal?: AbortSignal | undefined;
    stdin?: "inherit" | "ignore" | undefined;
    resolvedExecutable?: string | undefined;
    platform?: NodeJS.Platform | undefined;
  } = {},
): Promise<number> {
  const platform = options.platform ?? process.platform;
  const executable =
    options.resolvedExecutable ??
    invocation.resolvedExecutable ??
    (await resolvePassthroughExecutable(invocation, {
      cwd: options.cwd,
      platform,
    }));
  if (executable === null) {
    throw new Error(
      `toolkit: required executable not found: ${invocation.executable}`,
    );
  }
  if (
    platform === "win32" &&
    isBatchShimPath(executable) &&
    hasMultilineArg(invocation.args)
  ) {
    throw new Error(
      `toolkit: cannot pass multiline argument through Windows batch shim ${executable}; install the native executable or configure mise so it resolves directly`,
    );
  }
  const child = Bun.spawn([executable, ...invocation.args], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    env: await nativeEnvironment(invocation),
    // Cancelling the caller terminates the child; `exited` still resolves.
    ...(options.signal === undefined ? {} : { signal: options.signal }),
    // A caller that reserves stdout for its own report streams the child's
    // stdout to stderr instead.
    stdio: [
      options.stdin ?? "inherit",
      options.stdoutToStderr === true ? 2 : "inherit",
      "inherit",
    ],
    windowsHide: true,
  });
  return child.exited;
}
