import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { defaultCommandRunner } from "#lib/tend/process-probe.ts";
import type { CommandExecOptions } from "#lib/tend/types.ts";

/** Injectable process runner so reach/send logic is testable without a live core. */
export type AgentCommandRunner = (
  args: readonly string[],
  options?: CommandExecOptions,
) => Promise<{ exitCode: number; stdout: string; stderr: string }>;

/** Default runner: resolves `hc` from ~/.local/bin when PATH misses it, then delegates to tend's shared runner. */
export const defaultAgentRunner: AgentCommandRunner = (args, options) => {
  const [bin, ...rest] = args;
  if (bin === undefined)
    return Promise.resolve({
      exitCode: 127,
      stdout: "",
      stderr: "empty command",
    });
  const executable =
    bin === "hc"
      ? (Bun.which("hc", { PATH: path.join(os.homedir(), ".local", "bin") }) ??
        Bun.which("hc") ??
        bin)
      : bin;
  return defaultCommandRunner([executable, ...rest], {
    timeoutMs: 30_000,
    ...options,
  });
};

const TerminalFactsSchema = z.object({
  address: z.string(),
  argv: z.array(z.string()),
  created_ms: z.number(),
  cwd: z.string().nullish(),
  state: z.string(),
  pid: z.number().nullish(),
  labels: z.record(z.string(), z.string()).nullish(),
  status: z.object({ app: z.string().nullish() }).nullish(),
  foreground: z
    .object({
      argv: z.array(z.string()).nullish(),
      name: z.string(),
      pid: z.number(),
      cwd: z.string().nullish(),
    })
    .nullish(),
  /** Bare id of the terminal that started this one. `hc ls` omits it. */
  parent: z.string().nullish(),
});

export type HerdrTerminalFacts = z.infer<typeof TerminalFactsSchema>;

const INTERACTIVE_SHELLS = new Set([
  "bash",
  "dash",
  "fish",
  "ksh",
  "nu",
  "powershell",
  "pwsh",
  "sh",
  "zsh",
]);

function programName(program: string | null | undefined): string {
  return (program?.split(/[\\/]/u).at(-1) ?? "")
    .toLowerCase()
    .replaceAll(/^-|\.exe$/gu, "");
}

export function isShellProgram(program: string | null | undefined): boolean {
  return INTERACTIVE_SHELLS.has(programName(program));
}

function isBareInteractiveShell(facts: HerdrTerminalFacts): boolean {
  const [program, ...args] = facts.argv;
  return (
    facts.state === "live" &&
    facts.status == null &&
    facts.pid != null &&
    facts.pid === facts.foreground?.pid &&
    isShellProgram(program) &&
    programName(program) === programName(facts.foreground.argv?.[0]) &&
    args.every((arg) => /^(?:-[il]{1,2}|--login|--interactive)$/u.test(arg))
  );
}

const TerminalListReplySchema = z.object({
  id: z.literal(1),
  result: z.object({ terminals: z.array(TerminalFactsSchema) }),
});

/** The CLI list abbreviates argv and labels. terminal.list delivers both in one round trip. */
export async function listTerminalFacts(
  run: AgentCommandRunner = defaultAgentRunner,
): Promise<HerdrTerminalFacts[]> {
  const request = {
    jsonrpc: "2.0",
    id: 1,
    method: "terminal.list",
    params: {},
  };
  const result = await run(["hc", "connect"], {
    stdin: `${JSON.stringify(request)}\n`,
    timeoutMs: 3000,
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `Herdr terminal discovery exited ${String(result.exitCode)}`,
    );
  }
  try {
    const reply = TerminalListReplySchema.parse(JSON.parse(result.stdout));
    return reply.result.terminals;
  } catch {
    throw new Error("Herdr terminal discovery returned an invalid reply");
  }
}

const TerminalSchema = z.looseObject({
  address: z.string(),
  agent: z.string().optional(),
  cwd: z.string().optional(),
  state: z.string().optional(),
  status: z
    .union([
      z.string(),
      z.looseObject({
        app: z.string().optional(),
        state: z.string().optional(),
      }),
    ])
    .optional(),
  where: z.string().optional(),
});
const LsSchema = z.looseObject({
  machines: z
    .array(z.looseObject({ name: z.string(), state: z.string().optional() }))
    .optional(),
  terminals: z.array(TerminalSchema),
});
const GetSchema = z.looseObject({
  address: z.string(),
  state: z.string().optional(),
  cwd: z.string().nullish(),
  labels: z.record(z.string(), z.string()).nullish(),
  status: z
    .union([
      z.string(),
      z.looseObject({ app: z.string().nullish(), state: z.string().nullish() }),
    ])
    .nullish(),
  foreground: z
    .looseObject({ cwd: z.string().nullish(), name: z.string().nullish() })
    .nullish(),
});
const TerminalNotFoundSchema = z.object({
  error: z.object({ kind: z.literal("not_found") }),
});

export type HerdrTerminal = {
  address: string;
  bare: string;
  machine: string | null;
  app: string | null;
  state: string | null;
  cwd: string | null;
  where: string | null;
  /** Bare id of the terminal that started this one, from `terminal.list`. */
  parent?: string | undefined;
  /** Terminal labels from `terminal.list` (e.g. `sj.usage.launch`, `herdr.agent-name`). */
  labels?: Readonly<Record<string, string>> | undefined;
};
export type HerdrLocation = {
  spaceId: string;
  spaceName: string | null;
  tabId: string;
  tabName: string | null;
  pane: string | null;
};

function bareOf(address: string): string {
  return address.slice(address.lastIndexOf("/") + 1);
}
function machineOf(address: string): string | null {
  const i = address.indexOf("/");
  return i === -1 ? null : address.slice(0, i);
}
function statusOf(status: z.infer<typeof TerminalSchema>["status"]): {
  app: string | null;
  state: string | null;
} {
  return status === undefined
    ? { app: null, state: null }
    : typeof status === "string"
      ? { app: null, state: status }
      : { app: status.app ?? null, state: status.state ?? null };
}

export class HerdrClient {
  constructor(private readonly run: AgentCommandRunner = defaultAgentRunner) {}

  async list(): Promise<{
    machines: string[];
    connectedMachines?: string[];
    terminals: HerdrTerminal[];
  }> {
    let result: { exitCode: number; stdout: string; stderr: string };
    try {
      result = await this.run(["hc", "ls", "--json"]);
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Herdr discovery failed: ${detail}`, { cause: error });
    }
    if (result.exitCode !== 0)
      throw new Error(
        `Herdr discovery failed: hc ls exited ${String(result.exitCode)}: ${result.stderr.trim() || result.stdout.trim()}`,
      );
    let parsed: z.infer<typeof LsSchema>;
    try {
      parsed = LsSchema.parse(JSON.parse(result.stdout));
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`Herdr discovery failed: invalid hc ls JSON: ${detail}`, {
        cause: error,
      });
    }
    const extras = await this.terminalExtras();
    return {
      machines: (parsed.machines ?? []).map((m) => m.name),
      connectedMachines: (parsed.machines ?? [])
        .filter((machine) => machine.state === "connected")
        .map((machine) => machine.name),
      terminals: parsed.terminals.map((t) => {
        const { app, state } = statusOf(t.status);
        const bare = bareOf(t.address);
        const extra = extras.get(t.address);
        return {
          address: t.address,
          bare,
          machine: machineOf(t.address),
          app: t.agent ?? app,
          state,
          cwd: t.cwd ?? null,
          where: t.where ?? null,
          ...(extra?.parent === undefined ? {} : { parent: extra.parent }),
          ...(extra?.labels === undefined ? {} : { labels: extra.labels }),
        };
      }),
    };
  }

  /** `hc ls` drops `parent` and `labels`. `terminal.list` delivers both in one round trip. */
  private async terminalExtras(): Promise<
    Map<
      string,
      {
        readonly parent?: string | undefined;
        readonly labels?: Readonly<Record<string, string>> | undefined;
      }
    >
  > {
    try {
      const facts = await listTerminalFacts(this.run);
      const extras = new Map<
        string,
        {
          readonly parent?: string | undefined;
          readonly labels?: Readonly<Record<string, string>> | undefined;
        }
      >();
      for (const fact of facts) {
        const parent = fact.parent?.trim();
        const hasParent = parent !== undefined && parent.length > 0;
        const labels =
          fact.labels !== undefined &&
          fact.labels !== null &&
          Object.keys(fact.labels).length > 0
            ? fact.labels
            : undefined;
        if (!hasParent && labels === undefined) continue;
        extras.set(fact.address, {
          ...(hasParent ? { parent } : {}),
          ...(labels === undefined ? {} : { labels }),
        });
      }
      return extras;
    } catch {
      return new Map();
    }
  }

  async bareShells(): Promise<Set<string>> {
    const facts = await listTerminalFacts(this.run);
    return new Set(
      facts
        .filter((terminal) => isBareInteractiveShell(terminal))
        .map((terminal) => terminal.address),
    );
  }

  async terminalEnded(address: string): Promise<boolean> {
    try {
      const result = await this.run(["hc", "get", address, "--json"], {
        timeoutMs: 3000,
      });
      if (result.exitCode === 0) {
        const terminal = GetSchema.parse(JSON.parse(result.stdout));
        return terminal.address === address && terminal.state === "finished";
      }
      return (
        result.exitCode === 3 &&
        TerminalNotFoundSchema.safeParse(JSON.parse(result.stderr)).success
      );
    } catch {
      return false;
    }
  }

  async get(address: string): Promise<{
    address: string;
    space: string | null;
    tab: string | null;
    app: string | null;
    state: string | null;
    cwd: string | null;
  } | null> {
    const result = await this.run(["hc", "get", address, "--json"]);
    if (result.exitCode !== 0) return null;
    try {
      const parsed = GetSchema.parse(JSON.parse(result.stdout));
      const rawStatus = parsed.status ?? undefined;
      const app =
        typeof rawStatus === "object" ? (rawStatus.app ?? null) : null;
      const state =
        typeof rawStatus === "string"
          ? rawStatus
          : typeof rawStatus === "object"
            ? (rawStatus.state ?? null)
            : null;
      return {
        address: parsed.address,
        space: parsed.labels?.["herdr.space"] ?? null,
        tab: parsed.labels?.["herdr.tab"] ?? null,
        app,
        state,
        cwd: parsed.foreground?.cwd ?? parsed.cwd ?? null,
      };
    } catch {
      return null;
    }
  }

  /** Best-effort space/tab names from the Herdr window; empty when no window answers. */
  async locations(): Promise<Map<string, HerdrLocation>> {
    const map = new Map<string, HerdrLocation>();
    const result = await this.run(["herdr-app", "ls"]);
    if (result.exitCode !== 0) return map;
    try {
      const data = z
        .looseObject({
          spaces: z.array(
            z.looseObject({
              id: z.string(),
              name: z.string().optional(),
              tabs: z.array(
                z.looseObject({
                  id: z.string(),
                  name: z.string().optional(),
                  terminals: z.array(
                    z.looseObject({
                      terminal: z.string(),
                      pane: z.string().optional(),
                    }),
                  ),
                }),
              ),
            }),
          ),
        })
        .parse(JSON.parse(result.stdout));
      for (const space of data.spaces)
        for (const tab of space.tabs)
          for (const term of tab.terminals)
            map.set(term.terminal, {
              spaceId: space.id,
              spaceName: space.name ?? null,
              tabId: tab.id,
              tabName: tab.name ?? null,
              pane: term.pane ?? null,
            });
    } catch {
      return map;
    }
    return map;
  }

  async send(
    address: string,
    text: string,
    force: boolean,
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    return this.run([
      "hc",
      "send",
      ...(force ? ["--force"] : []),
      "--json",
      address,
      text,
    ]);
  }
}
