import type { HerdrTerminalFacts } from "./herdr.ts";
import type { AgentUsage } from "./usage-types.ts";

const PROVIDERS: ReadonlyMap<string, string> = new Map([
  ["agy", "antigravity"],
  ["antigravity", "antigravity"],
  ["claude", "claude-code"],
  ["claude-code", "claude-code"],
  ["codex", "codex"],
  ["cursor", "cursor"],
  ["cursor-agent", "cursor"],
  ["grok", "grok"],
  ["kimi", "kimi"],
  ["kimi-code", "kimi"],
  ["muse", "muse"],
]);

function providerName(program: string | null | undefined): string | undefined {
  const name = program
    ?.split(/[\\/]/u)
    .at(-1)
    ?.replace(/\.(?:exe|cmd|bat)$/iu, "")
    .toLowerCase();
  return name === undefined ? undefined : PROVIDERS.get(name);
}

export function readManagedLaunch(
  terminal: HerdrTerminalFacts,
): string | undefined {
  const launchId = terminal.labels?.["sj.usage.launch"];
  const pid = terminal.labels?.["sj.usage.pid"];
  if (launchId === undefined || launchId.length === 0) return undefined;
  if (pid !== undefined && String(terminal.foreground?.pid) !== pid)
    return undefined;
  return launchId;
}

function argumentsBelongToProvider(
  argv: readonly string[],
  provider: string,
): boolean {
  const executable = providerName(argv[0]);
  return (
    executable === provider || (executable === "grok" && provider === "cursor")
  );
}

export function readTerminalProgram(
  terminal: HerdrTerminalFacts,
  launchId: string | undefined,
): { provider: string; argv: readonly string[] } | undefined {
  const foreground = terminal.foreground;
  const reportedProvider = providerName(terminal.status?.app);
  const foregroundProvider = providerName(foreground?.name);
  const managedProvider =
    launchId === undefined
      ? undefined
      : providerName(terminal.labels?.["sj.usage.provider"]);
  const provider =
    managedProvider ??
    foregroundProvider ??
    reportedProvider ??
    providerName(terminal.argv[0]);
  if (provider === undefined) return undefined;
  const foregroundArgv = foreground?.argv ?? [];
  const argv = argumentsBelongToProvider(foregroundArgv, provider)
    ? foregroundArgv
    : argumentsBelongToProvider(terminal.argv, provider)
      ? terminal.argv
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
