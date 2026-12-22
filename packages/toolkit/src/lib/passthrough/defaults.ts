import type {
  DefaultArgument,
  DefaultEnvironment,
  PassthroughSpec,
} from "./types.ts";

function argsBeforeBoundary(args: readonly string[]): readonly string[] {
  const boundary = args.indexOf("--");
  return boundary === -1 ? args : args.slice(0, boundary);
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

export function hasEnvironmentValue(
  env: Record<string, string | undefined>,
  name: string,
): boolean {
  const value = env[name];
  return value !== undefined && value.length > 0;
}

export function appendBeforeBoundary(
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

export function selectDefaultArguments(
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

export function resolveDefaultEnvironmentValue(
  entry: DefaultEnvironment,
  env: Record<string, string | undefined>,
): string {
  return typeof entry.value === "function" ? entry.value(env) : entry.value;
}

export function shouldApplyDefaultEnvironment(
  entry: DefaultEnvironment,
  args: readonly string[],
  environment: Record<string, string | undefined>,
  env: Record<string, string | undefined>,
): boolean {
  if (entry.whenArgs !== undefined && !entry.whenArgs(args)) return false;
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
