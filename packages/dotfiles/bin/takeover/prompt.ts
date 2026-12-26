// Fallback handoff markdown & recovery prompt builder for detached Herdr takeovers.
import type { SessionArtifacts } from "./artifacts.ts";

export type PromptExecResult = {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
};

export type PromptPreparedSummary = {
  readonly title: string;
  readonly cwd: string;
  readonly handoffPath: string;
  readonly prompt: string;
  readonly artifacts?: SessionArtifacts | null;
};

export type PromptRequest = {
  readonly terminal: string;
  readonly tabName: string | null;
  readonly splitTab: boolean;
  readonly cwd: string;
  readonly provider: string;
  readonly machine: string | null;
  readonly agentArgs: readonly string[];
  readonly agentEnv?: Readonly<Record<string, string>>;
  readonly safe: boolean;
  readonly launcher: "wrapper" | "profile" | "auto";
  readonly sessionTitle?: string | null;
  readonly sourceProvider?: string | null;
  readonly sourceStatus?: string | null;
  readonly waitForConfirmation?: boolean;
  readonly sourceArgv?: readonly string[];
  readonly note: string | null;
  readonly prepared: PromptPreparedSummary | null;
};

export type PromptRuntime = {
  readonly writeFallbackHandoff?: (
    m: string | null,
    terminal: string,
    md: string,
  ) => Promise<string | null>;
  readonly findSessionArtifacts?: (
    m: string | null,
    terminal: string,
    cwd: string,
    sourceArgv?: readonly string[],
  ) => Promise<SessionArtifacts | null>;
  readonly hc: (args: string[]) => Promise<PromptExecResult>;
};

export type FallbackPromptParams = {
  readonly target: string;
  readonly cwd: string;
  readonly screen: string;
  readonly note: string | null;
  readonly sessionTitle: string;
  readonly sourceProvider: string;
  readonly sourceStatus: string;
  readonly waitForConfirmation: boolean;
  readonly artifacts: SessionArtifacts | null;
};

function buildPromptHeaderLines(params: FallbackPromptParams): {
  readonly mdMeta: readonly string[];
  readonly promptHeader: readonly string[];
} {
  const statusSuffix =
    params.sourceStatus === "" ? "" : ` (${params.sourceStatus})`;
  const sf = params.artifacts?.sessionFile ?? null;
  const pf = params.artifacts?.planFiles ?? [];
  const mdMeta: string[] = [];
  const promptHeader: string[] = [];
  if (params.sessionTitle !== "") {
    mdMeta.push(`- Session: ${params.sessionTitle}`);
    promptHeader.push(`Session: ${params.sessionTitle}`);
  }
  if (params.sourceProvider !== "") {
    mdMeta.push(`- Previous provider: ${params.sourceProvider}${statusSuffix}`);
    promptHeader.push(
      `Previous agent: ${params.sourceProvider}${statusSuffix}`,
    );
  }
  mdMeta.push(`- Working directory: \`${params.cwd}\``);
  promptHeader.push(`Working directory: ${params.cwd}`);
  if (sf !== null) {
    mdMeta.push(`- Session transcript: \`${sf}\``);
    promptHeader.push(`Session transcript file: ${sf}`);
  }
  if (pf.length > 0) {
    mdMeta.push(`- Plan file(s): ${pf.map((p) => `\`${p}\``).join(", ")}`);
    promptHeader.push("Plan file(s):", ...pf.map((p) => `- ${p}`));
  }
  return { mdMeta, promptHeader };
}

export function buildFallbackPrompt(params: FallbackPromptParams): {
  readonly md: string;
  readonly prompt: string;
} {
  const { mdMeta, promptHeader } = buildPromptHeaderLines(params);
  const noteMd =
    params.note === null ? "" : `\n## User Note\n\n${params.note}\n`;
  const md = `# Session Handoff (${params.target})\n\n${mdMeta.join("\n")}\n${noteMd}\n## Recent Terminal Output\n\n\`\`\`text\n${params.screen || "(terminal screen was empty)"}\n\`\`\`\n`;
  const excerpt =
    params.screen.split("\n").slice(-120).join("\n").trim() || "(empty)";
  const modeLine = params.waitForConfirmation
    ? "Summarize where the previous session left off and your proposed next step, then wait for the user's confirmation before editing files or running mutating/external commands."
    : "If the previous session was clearly paused waiting on a user question, plan approval, or merge authorization, ask the user before proceeding; otherwise continue the work seamlessly from the current state.";
  const handoffNote =
    params.note === null ? "" : `\nUser handoff note:\n${params.note}`;
  const prompt = [
    "You are taking over a coding session from another agent that stalled or hit a usage limit.",
    ...promptHeader,
    `{{HANDOFF_LINE}}${handoffNote}`,
    `\nRecent terminal output from the previous session (last 120 lines):\n\`\`\`text\n${excerpt}\n\`\`\``,
    "\nRecovery instructions:\n1. Read the plan file(s) above first if present, inspect the session transcript file if earlier context is needed beyond the terminal excerpt, and run `git status`, `git diff --stat`, and `git log -n 5 --oneline`.\n2. Check any open PR, CI status, or Tracker/Forum thread referenced in the terminal output or branch before acting.\n3. Verify what is actually done vs. incomplete in the workspace — do not trust truncated 'done' claims without checking files/diff, and do not redo already-committed work.\n4. " +
      modeLine,
  ].join("\n");
  return { md, prompt };
}

const firstLine = (res: PromptExecResult, fallback: string): string =>
  ((res.stderr.trim() === "" ? res.stdout : res.stderr).trim().split("\n")[0] ??
    "") ||
  fallback;

const optText = (v: string | null | undefined): string =>
  typeof v === "string" ? v.trim() : "";

const PROVIDER_COMMAND: Readonly<Record<string, string>> = {
  "claude-code": "claude",
  codex: "codex",
  antigravity: "agy",
  grok: "grok",
  muse: "muse",
};

function agentCommand(req: PromptRequest, args: string[]): string[] {
  const cmd = PROVIDER_COMMAND[req.provider];
  if (cmd === undefined) {
    throw new Error(`No wrapper command for provider ${req.provider}.`);
  }
  if (req.launcher === "wrapper") {
    const envPairs = [
      ...(req.safe ? ["AGENT_SAFE=1"] : []),
      ...Object.entries(req.agentEnv ?? {}).map(([k, v]) => `${k}=${v}`),
    ];
    return [...(envPairs.length > 0 ? ["env", ...envPairs] : []), cmd, ...args];
  }
  return [...(req.safe ? ["agent-safe"] : []), cmd, ...args];
}

const GENERIC_TITLES = new Set(["session takeover", "session"]);

function resolveTabTitle(
  req: PromptRequest,
  preparedTitle: string,
  shortTitle: (t: string) => string,
): string | null {
  const explicit = req.tabName?.trim() ?? "";
  if (explicit !== "") return explicit;
  const session = req.sessionTitle?.trim() ?? "";
  if (session !== "" && !GENERIC_TITLES.has(session.toLowerCase())) {
    return shortTitle(session);
  }
  const prep = preparedTitle.trim();
  if (prep !== "" && !GENERIC_TITLES.has(prep.toLowerCase())) {
    return shortTitle(prep);
  }
  return null;
}

export function launchAgent<T extends PromptRequest>(
  req: T,
  prepared: { readonly title: string; readonly prompt: string },
  helpers: {
    readonly shortTitle: (t: string) => string;
    readonly isCrossMachine: (r: T) => boolean;
  },
): { argv: string[]; task: string | null; tabTitle: string | null } {
  const tabTitle = resolveTabTitle(req, prepared.title, helpers.shortTitle);
  const extra = [...req.agentArgs];
  if (tabTitle !== null && req.provider === "claude-code") {
    extra.push("--name", tabTitle);
  }
  if (req.provider === "antigravity") extra.push("-i", prepared.prompt);
  const asTask = req.provider !== "antigravity";
  const inline = req.splitTab && !helpers.isCrossMachine(req);
  const tail = inline
    ? asTask
      ? ["--", prepared.prompt]
      : []
    : asTask
      ? ["--"]
      : [];
  return {
    argv: agentCommand(req, [...extra, ...tail]),
    task: !inline && asTask ? prepared.prompt : null,
    tabTitle,
  };
}

export async function prepareHandoff(
  req: PromptRequest,
  rt: PromptRuntime,
  helpers: {
    readonly qualifiedTerminal: (t: string, m: string | null) => string;
    readonly bareTerminal: (t: string, m: string | null) => string;
  },
): Promise<PromptPreparedSummary> {
  if (req.prepared !== null) {
    return req.note === null || req.prepared.prompt.includes(req.note)
      ? req.prepared
      : {
          ...req.prepared,
          prompt: `${req.prepared.prompt}\n\nAdditional user handoff note:\n${req.note}`,
        };
  }
  const target = helpers.qualifiedTerminal(req.terminal, req.machine);
  const bare = helpers.bareTerminal(req.terminal, req.machine);
  const [read, artifacts] = await Promise.all([
    rt.hc(["read", "--lines", "500", target]),
    rt
      .findSessionArtifacts?.(req.machine, bare, req.cwd, req.sourceArgv)
      .catch(() => null) ?? Promise.resolve(null),
  ]);
  if (read.code !== 0) {
    throw new Error(
      `Could not read terminal ${target}: ${firstLine(read, "hc read failed")}`,
    );
  }
  const screen = read.stdout.trim();
  const title = req.tabName ?? req.sessionTitle ?? "Session takeover";
  const built = buildFallbackPrompt({
    target,
    cwd: req.cwd,
    screen,
    note: req.note,
    sessionTitle: optText(req.sessionTitle),
    sourceProvider: optText(req.sourceProvider),
    sourceStatus: optText(req.sourceStatus),
    waitForConfirmation: req.waitForConfirmation === true,
    artifacts,
  });
  const hp =
    (await rt.writeFallbackHandoff?.(req.machine, bare, built.md)) ?? "";
  const prompt =
    hp === ""
      ? built.prompt
      : built.prompt.replace(
          "{{HANDOFF_LINE}}",
          `Full captured terminal handoff file (500 lines): ${hp}\n`,
        );
  return {
    title,
    cwd: req.cwd,
    handoffPath: hp,
    prompt: prompt.replace("{{HANDOFF_LINE}}", ""),
    artifacts,
  };
}
