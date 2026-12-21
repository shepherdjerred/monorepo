import { defaultCommandRunner } from "#lib/tend/process-probe.ts";
import { isShellProgram, type HerdrTerminalFacts } from "./herdr.ts";
import type {
  AgentUsage,
  ProcessTreeEntry,
  ProcessTreeSnapshot,
} from "./usage-types.ts";

const PROVIDERS: ReadonlyMap<string, string> = new Map([
  ["agy", "antigravity"],
  ["antigravity", "antigravity"],
  ["claude", "claude-code"],
  ["claude-code", "claude-code"],
  ["codex", "codex"],
  ["grok", "grok"],
  ["kimi", "kimi"],
  ["kimi-code", "kimi"],
  ["muse", "muse"],
]);

const MAX_ANCESTOR_DEPTH = 32;
const MAX_UNWRAP_PASSES = 4;
const ENV_VALUE_FLAGS = new Set([
  "-u",
  "--unset",
  "-C",
  "--chdir",
  "-S",
  "--split-string",
]);

export type ProcessTreeRunner = (
  args: readonly string[],
  options?: { readonly timeoutMs?: number },
) => Promise<{ readonly exitCode: number; readonly stdout: string }>;

function baseProgramName(program: string | null | undefined): string {
  return (program?.split(/[\\/]/u).at(-1) ?? "")
    .replace(/\.(?:exe|cmd|bat)$/iu, "")
    .replace(/^-/u, "")
    .toLowerCase();
}

function providerName(program: string | null | undefined): string | undefined {
  const name = baseProgramName(program);
  return name.length === 0 ? undefined : PROVIDERS.get(name);
}

export function parseProcessTree(stdout: string): ProcessTreeSnapshot {
  const tree = new Map<number, ProcessTreeEntry>();
  for (const line of stdout.split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s*$/u.exec(line);
    if (match === null) continue;
    const [pid, ppid, pgid] = [
      Number(match[1]),
      Number(match[2]),
      Number(match[3]),
    ];
    if (
      Number.isInteger(pid) &&
      pid > 0 &&
      Number.isInteger(ppid) &&
      Number.isInteger(pgid)
    ) {
      tree.set(pid, { pid, ppid, pgid });
    }
  }
  return tree;
}

export async function snapshotProcessTree(
  runner: ProcessTreeRunner = defaultCommandRunner,
  platform: NodeJS.Platform = process.platform,
): Promise<ProcessTreeSnapshot> {
  if (platform === "win32") return new Map();
  try {
    const result = await runner(["ps", "-eo", "pid=,ppid=,pgid="], {
      timeoutMs: 2000,
    });
    return result.exitCode === 0 ? parseProcessTree(result.stdout) : new Map();
  } catch {
    return new Map();
  }
}

function parsePositivePid(
  value: number | null | undefined,
): number | undefined {
  return value !== undefined &&
    value !== null &&
    Number.isInteger(value) &&
    value > 0
    ? value
    : undefined;
}

function collectRootPids(
  roots: readonly (number | null | undefined)[],
): Set<number> {
  const rootSet = new Set<number>();
  for (const root of roots) {
    const pid = parsePositivePid(root);
    if (pid !== undefined) rootSet.add(pid);
  }
  return rootSet;
}

function nextParentPid(
  current: number,
  processes: ProcessTreeSnapshot,
): number | undefined {
  const entry = processes.get(current);
  return entry !== undefined && entry.ppid > 0 && entry.ppid !== current
    ? entry.ppid
    : undefined;
}

export function isLiveDescendantPid(
  targetPid: number,
  roots: readonly (number | null | undefined)[],
  processes: ProcessTreeSnapshot | undefined,
): boolean {
  if (
    processes === undefined ||
    parsePositivePid(targetPid) === undefined ||
    !processes.has(targetPid)
  ) {
    return false;
  }
  const rootSet = collectRootPids(roots);
  if (rootSet.size === 0) return false;
  const visited = new Set<number>();
  let current = targetPid;
  for (let depth = 0; depth <= MAX_ANCESTOR_DEPTH; depth += 1) {
    if (rootSet.has(current)) return true;
    if (visited.has(current) || current <= 1) return false;
    visited.add(current);
    const parent = nextParentPid(current, processes);
    if (parent === undefined) return false;
    current = parent;
  }
  return false;
}

function sharesForegroundShellGroup(
  targetPid: number,
  terminal: HerdrTerminalFacts,
  processes: ProcessTreeSnapshot | undefined,
): boolean {
  const fg = terminal.foreground;
  if (processes === undefined || fg == null || !isShellProgram(fg.name)) {
    return false;
  }
  const target = processes.get(targetPid);
  const fgEntry = processes.get(fg.pid);
  return (
    target !== undefined &&
    fgEntry !== undefined &&
    target.pgid > 0 &&
    target.pgid === fgEntry.pgid
  );
}

export function readManagedLaunch(
  terminal: HerdrTerminalFacts,
  processes?: ProcessTreeSnapshot,
): string | undefined {
  const launchId = terminal.labels?.["sj.usage.launch"];
  const pid = terminal.labels?.["sj.usage.pid"];
  if (launchId === undefined || launchId.length === 0) return undefined;
  if (pid === undefined || pid.length === 0) return launchId;
  if (String(terminal.foreground?.pid) === pid) return launchId;
  if (!/^[1-9]\d*$/u.test(pid)) return undefined;
  const targetPid = Number(pid);
  if (
    isLiveDescendantPid(
      targetPid,
      [terminal.foreground?.pid, terminal.pid],
      processes,
    ) ||
    sharesForegroundShellGroup(targetPid, terminal, processes)
  ) {
    return launchId;
  }
  return undefined;
}

function stripEnvPrefix(argv: readonly string[]): readonly string[] {
  if (baseProgramName(argv[0]) !== "env") return argv;
  let index = 1;
  while (index < argv.length) {
    const arg = argv[index] ?? "";
    if (arg === "--") {
      index += 1;
      break;
    }
    if (ENV_VALUE_FLAGS.has(arg)) {
      index += 2;
      continue;
    }
    if (arg.startsWith("-") || /^[A-Za-z_]\w*=/u.test(arg)) {
      index += 1;
      continue;
    }
    break;
  }
  return index < argv.length ? argv.slice(index) : argv;
}

function findShellPositionalStart(argv: readonly string[]): number | undefined {
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index] ?? "";
    if (arg === "--command" || /^-[A-Za-z]*c$/u.test(arg)) return index + 2;
    if (arg.startsWith("--command=")) return index + 1;
    if (arg === "--" || !arg.startsWith("-")) return undefined;
  }
  return undefined;
}

function stripShellWrapper(argv: readonly string[]): readonly string[] {
  if (!isShellProgram(argv[0])) return argv;
  const posStart = findShellPositionalStart(argv);
  if (posStart === undefined || posStart >= argv.length) return argv;
  let rest = argv.slice(posStart);
  if (rest[0] === "--" && rest.length > 1) rest = rest.slice(1);
  if (rest.length > 1 && (isShellProgram(rest[0]) || rest[0] === "_")) {
    rest = rest.slice(1);
  }
  return rest;
}

function stripCommandAndAssignments(
  argv: readonly string[],
): readonly string[] {
  let current = argv;
  if (current[0] === "command" && current.length > 1) {
    current =
      current[1] === "--" && current.length > 2
        ? current.slice(2)
        : current.slice(1);
  }
  let index = 0;
  while (
    index + 1 < current.length &&
    /^[A-Za-z_]\w*=/u.test(current[index] ?? "")
  ) {
    index += 1;
  }
  return index > 0 ? current.slice(index) : current;
}

export function unwrapShellArgv(argv: readonly string[]): readonly string[] {
  let current = argv;
  for (let pass = 0; pass < MAX_UNWRAP_PASSES; pass += 1) {
    const next = stripCommandAndAssignments(
      stripEnvPrefix(stripShellWrapper(current)),
    );
    if (next === current) break;
    current = next;
  }
  return current;
}

function isBareShellForeground(
  terminal: HerdrTerminalFacts,
  unwrappedForeground: readonly string[],
): boolean {
  return (
    terminal.foreground != null &&
    isShellProgram(terminal.foreground.name) &&
    providerName(unwrappedForeground[0]) === undefined
  );
}

export function readTerminalProgram(
  terminal: HerdrTerminalFacts,
  launchId: string | undefined,
): { provider: string; argv: readonly string[] } | undefined {
  const foreground = terminal.foreground;
  const foregroundArgv = unwrapShellArgv(foreground?.argv ?? []);
  const terminalArgv = unwrapShellArgv(terminal.argv);
  const managedProvider =
    launchId === undefined
      ? undefined
      : providerName(terminal.labels?.["sj.usage.provider"]);
  const fallbackTerminalProvider = isBareShellForeground(
    terminal,
    foregroundArgv,
  )
    ? undefined
    : providerName(terminalArgv[0]);
  const provider =
    managedProvider ??
    providerName(foreground?.name) ??
    providerName(terminal.status?.app) ??
    providerName(foregroundArgv[0]) ??
    fallbackTerminalProvider;
  if (provider === undefined) return undefined;
  const argv =
    providerName(foregroundArgv[0]) === provider
      ? foregroundArgv
      : providerName(terminalArgv[0]) === provider
        ? terminalArgv
        : [];
  return { provider, argv };
}

function bareValue(value: string | undefined): string | undefined {
  return value?.replace(/^(["'])(.*)\1$/u, "$2");
}

function modelValue(value: string | undefined): string | undefined {
  return value !== undefined && /^\w[\w./:+-]{0,127}$/u.test(value)
    ? value
    : undefined;
}

function effortValue(value: string | undefined): string | undefined {
  return value !== undefined &&
    /^(?:none|minimal|low|medium|high|xhigh|max|ultra|on|off|enabled|disabled)$/iu.test(
      value,
    )
    ? value
    : undefined;
}

type LaunchChoice = { model?: string | undefined; effort?: string | undefined };

function readArgumentChoice(
  flag: string | undefined,
  value: string | undefined,
): LaunchChoice {
  const unquoted = bareValue(value);
  if (flag === "--model" || flag === "-m") {
    return { model: modelValue(unquoted) };
  }
  if (flag === "--effort" || flag === "--thinking") {
    return { effort: effortValue(unquoted) };
  }
  if (flag !== "--config" && flag !== "-c") return {};
  const match = /^(model|model_reasoning_effort)=(.+)$/u.exec(unquoted ?? "");
  const setting = bareValue(match?.[2]);
  if (match?.[1] === "model") return { model: modelValue(setting) };
  if (match?.[1] === "model_reasoning_effort")
    return { effort: effortValue(setting) };
  return {};
}

function readLaunchFlag(
  arg: string | undefined,
  next: string | undefined,
): { choice: LaunchChoice; takesValue: boolean } {
  if (arg === "--thinking" || arg === "--no-thinking") {
    return {
      choice: { effort: arg === "--thinking" ? "on" : "off" },
      takesValue: false,
    };
  }
  const flag = /^(--model|--effort|--thinking|--config|-m|-c)(?:=(.+))?$/u.exec(
    arg ?? "",
  );
  if (flag === null) {
    return {
      choice:
        arg?.startsWith("-c") === true
          ? readArgumentChoice("-c", arg.slice(2))
          : {},
      takesValue: false,
    };
  }
  const inline = flag[2];
  return {
    choice: readArgumentChoice(flag[1], inline ?? next),
    takesValue: inline === undefined,
  };
}

export function readLaunchSettings(
  terminal: HerdrTerminalFacts,
  argv: readonly string[],
  launchId: string | undefined,
): Partial<AgentUsage> {
  let choice: LaunchChoice = {};
  for (let index = 1; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") break;
    const parsed = readLaunchFlag(arg, argv[index + 1]);
    choice = { ...choice, ...parsed.choice };
    if (parsed.takesValue) index += 1;
  }
  if (launchId !== undefined) {
    choice.model ??= modelValue(terminal.labels?.["sj.usage.model"]);
    choice.effort ??= effortValue(terminal.labels?.["sj.usage.effort"]);
  }
  const { model, effort } = choice;
  return {
    ...(model === undefined ? {} : { model, modelSource: "launch" }),
    ...(effort === undefined ? {} : { effort, effortSource: "launch" }),
  };
}
