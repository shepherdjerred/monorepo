import path from "node:path";
import { z } from "zod";
import { listTerminalFacts, type HerdrTerminalFacts } from "./herdr.ts";
import {
  defaultAgentReporterPaths,
  readLocalJson,
  readLocalSessionRecord,
  type LocalSessionRecord,
} from "./state.ts";
import { readCodexUsage } from "./usage-codex.ts";
import { readKimiUsage } from "./usage-kimi.ts";
import {
  readLaunchSettings,
  readManagedLaunch,
  readTerminalProgram,
} from "./usage-launch.ts";
import { readMuseUsage } from "./usage-muse.ts";
import {
  AgentUsageSchema,
  LocalTerminalIdSchema,
  type AgentUsage,
  type AgentUsageInput,
} from "./usage-types.ts";

const UsageSnapshotSchema = z.object({
  launchId: z.string().min(1),
  session: AgentUsageSchema,
});

type StoredUsage = {
  readonly snapshot?: AgentUsage | undefined;
  readonly identity?: LocalSessionRecord | undefined;
};

async function readStoredUsage(
  reporter: ReturnType<typeof defaultAgentReporterPaths>,
  id: string,
  provider: string,
  launchId: string | undefined,
): Promise<StoredUsage> {
  if (launchId === undefined) return {};
  const [candidateIdentity, candidateSnapshot] = await Promise.all([
    readLocalSessionRecord(reporter.sessionsDir, id),
    readLocalJson(
      path.join(reporter.root, "usage", `${id}.json`),
      UsageSnapshotSchema,
    ),
  ]);
  const snapshot =
    candidateSnapshot?.launchId === launchId &&
    candidateSnapshot.session.provider === provider
      ? candidateSnapshot.session
      : undefined;
  const identity =
    candidateIdentity?.hcTerminal === id &&
    candidateIdentity.harness === provider &&
    candidateIdentity.launchId === launchId &&
    (snapshot?.sessionId === undefined ||
      snapshot.sessionId === candidateIdentity.sessionId)
      ? candidateIdentity
      : undefined;
  return { snapshot, identity };
}

function identityUsage(
  identity: LocalSessionRecord | undefined,
): Partial<AgentUsage> {
  if (identity === undefined) return {};
  return {
    sessionId: identity.sessionId,
    ...(identity.model === undefined
      ? {}
      : {
          model: identity.model,
          modelSource: identity.modelSource ?? "launch",
        }),
    ...(identity.effort === undefined
      ? {}
      : {
          effort: identity.effort,
          effortSource: identity.effortSource ?? "launch",
        }),
  };
}

const ADAPTERS: ReadonlyMap<
  string,
  (input: AgentUsageInput) => Promise<Partial<AgentUsage>>
> = new Map([
  ["codex", readCodexUsage],
  ["kimi", readKimiUsage],
  ["muse", readMuseUsage],
]);

async function adapterUsage(
  input: AgentUsageInput,
): Promise<Partial<AgentUsage>> {
  try {
    return (await ADAPTERS.get(input.provider)?.(input)) ?? {};
  } catch {
    // Isolate unavailable or unreadable telemetry to this terminal, and avoid
    // printing errors that can include transcript contents.
    console.error(
      `Usage telemetry unavailable for ${input.id} (${input.provider}).`,
    );
    return {};
  }
}

async function collectTerminal(
  terminal: HerdrTerminalFacts,
  reporter: ReturnType<typeof defaultAgentReporterPaths>,
  now: number,
): Promise<AgentUsage | undefined> {
  const launchId = readManagedLaunch(terminal);
  const program = readTerminalProgram(terminal, launchId);
  if (program === undefined) return undefined;
  const { provider, argv } = program;
  const id = terminal.address;
  const { snapshot, identity } = await readStoredUsage(
    reporter,
    id,
    provider,
    launchId,
  );
  const launch = readLaunchSettings(terminal, argv, launchId);
  const usage = {
    provider,
    ...launch,
    ...identityUsage(identity),
    ...(await adapterUsage({
      provider,
      id,
      argv,
      home: reporter.home,
      cwd: terminal.foreground?.cwd ?? terminal.cwd ?? undefined,
      launchId,
      identity,
      sessionId: snapshot?.sessionId,
      createdMs: terminal.created_ms,
      pid: terminal.pid ?? undefined,
      foregroundPid: terminal.foreground?.pid,
    })),
    ...snapshot,
  };
  const parsed = AgentUsageSchema.safeParse(usage);
  if (!parsed.success) return { provider, ...launch };
  const result = parsed.data;
  if (result.limits !== undefined) {
    result.limits = result.limits.filter(
      (limit) => limit.resetsAt === undefined || limit.resetsAt > now,
    );
  }
  return result;
}

export async function readAgentUsage(
  ids: readonly string[],
  options: {
    home?: string;
    list?: () => Promise<HerdrTerminalFacts[]>;
    now?: number;
  } = {},
): Promise<{ terminals: Record<string, AgentUsage> }> {
  const requested = new Set(
    ids.map((id) => {
      const parsed = LocalTerminalIdSchema.safeParse(id);
      if (!parsed.success)
        throw new Error(
          "Agent usage expects local Herdr terminal IDs such as t7.",
        );
      return parsed.data;
    }),
  );
  const reporter = defaultAgentReporterPaths(options.home);
  const now = options.now ?? Date.now();
  const facts = await (options.list ?? listTerminalFacts)();
  const terminals = facts.filter(
    (terminal) =>
      terminal.state === "live" &&
      LocalTerminalIdSchema.safeParse(terminal.address).success &&
      (requested.size === 0 || requested.has(terminal.address)),
  );
  const results = await Promise.all(
    terminals.map(async (terminal) => ({
      id: terminal.address,
      usage: await collectTerminal(terminal, reporter, now),
    })),
  );
  const output: Record<string, AgentUsage> = {};
  for (const { id, usage } of results) {
    if (usage !== undefined) output[id] = usage;
  }
  return { terminals: output };
}
