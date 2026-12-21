import { readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { listTerminalFacts, type HerdrTerminalFacts } from "./herdr.ts";
import {
  defaultAgentReporterPaths,
  LocalSessionRecordSchema,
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
  snapshotProcessTree,
} from "./usage-launch.ts";
import { readMuseUsage } from "./usage-muse.ts";
import {
  AgentUsageSchema,
  LocalTerminalIdSchema,
  type AgentUsage,
  type AgentUsageInput,
  type ProcessTreeSnapshot,
} from "./usage-types.ts";

const UsageSnapshotSchema = z.object({
  launchId: z.string().min(1),
  session: AgentUsageSchema,
});

type StoredUsage = {
  readonly snapshot?: AgentUsage | undefined;
  readonly identity?: LocalSessionRecord | undefined;
};

type IdentityCriteria = {
  readonly id: string;
  readonly provider: string;
  readonly launchId: string;
  readonly snapshotSessionId: string | undefined;
};

type UsageBatchContext = {
  readonly reporter: ReturnType<typeof defaultAgentReporterPaths>;
  readonly now: number;
  readonly processes: ProcessTreeSnapshot;
  readonly loadIdentityFiles: () => Promise<readonly LocalSessionRecord[]>;
};

function matchesStoredIdentity(
  record: LocalSessionRecord,
  criteria: IdentityCriteria,
): boolean {
  return (
    record.hcTerminal === criteria.id &&
    record.harness === criteria.provider &&
    record.launchId === criteria.launchId &&
    (criteria.snapshotSessionId === undefined ||
      criteria.snapshotSessionId === record.sessionId)
  );
}

async function readIdentitySessionFiles(
  sessionsDir: string,
): Promise<LocalSessionRecord[]> {
  let names: string[];
  try {
    names = await readdir(sessionsDir);
  } catch {
    return [];
  }
  const identityNames = names.filter(
    (name) => name.startsWith("identity-") && name.endsWith(".json"),
  );
  const parsed = await Promise.all(
    identityNames.map((name) =>
      readLocalJson(path.join(sessionsDir, name), LocalSessionRecordSchema),
    ),
  );
  return parsed.filter((record) => record !== undefined);
}

function pickLatestIdentity(
  records: readonly LocalSessionRecord[],
): LocalSessionRecord | undefined {
  if (records.length <= 1) return records[0];
  return records.toSorted((left, right) => {
    const byUpdated = (right.updatedAt ?? "").localeCompare(
      left.updatedAt ?? "",
    );
    if (byUpdated !== 0) return byUpdated;
    return (right.startedAt ?? "").localeCompare(left.startedAt ?? "");
  })[0];
}

async function readStoredUsage(
  context: Pick<UsageBatchContext, "reporter" | "loadIdentityFiles">,
  id: string,
  provider: string,
  launchId: string | undefined,
): Promise<StoredUsage> {
  if (launchId === undefined) return {};
  const { reporter } = context;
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
  const criteria: IdentityCriteria = {
    id,
    provider,
    launchId,
    snapshotSessionId: snapshot?.sessionId,
  };
  if (
    candidateIdentity !== undefined &&
    matchesStoredIdentity(candidateIdentity, criteria)
  ) {
    return { snapshot, identity: candidateIdentity };
  }
  const identityFiles = await context.loadIdentityFiles();
  const fallbackMatches = identityFiles.filter((record) =>
    matchesStoredIdentity(record, criteria),
  );
  return { snapshot, identity: pickLatestIdentity(fallbackMatches) };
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
  context: UsageBatchContext,
): Promise<AgentUsage | undefined> {
  const launchId = readManagedLaunch(terminal, context.processes);
  const program = readTerminalProgram(terminal, launchId);
  if (program === undefined) return undefined;
  const { provider, argv } = program;
  const id = terminal.address;
  const { snapshot, identity } = await readStoredUsage(
    context,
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
      home: context.reporter.home,
      cwd: terminal.foreground?.cwd ?? terminal.cwd ?? undefined,
      launchId,
      identity,
      sessionId: snapshot?.sessionId,
      createdMs: terminal.created_ms,
      pid: terminal.pid ?? undefined,
      foregroundPid: terminal.foreground?.pid,
      processes: context.processes,
    })),
    ...snapshot,
  };
  const parsed = AgentUsageSchema.safeParse(usage);
  if (!parsed.success) return { provider, ...launch };
  const result = parsed.data;
  if (result.limits !== undefined) {
    result.limits = result.limits.filter(
      (limit) => limit.resetsAt === undefined || limit.resetsAt > context.now,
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
    processes?: ProcessTreeSnapshot;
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
  const processes =
    options.processes ??
    (terminals.length > 0 ? await snapshotProcessTree() : new Map());
  let identityFilesPromise: Promise<LocalSessionRecord[]> | undefined;
  const context: UsageBatchContext = {
    reporter,
    now,
    processes,
    loadIdentityFiles: () =>
      (identityFilesPromise ??= readIdentitySessionFiles(reporter.sessionsDir)),
  };
  const results = await Promise.all(
    terminals.map(async (terminal) => ({
      id: terminal.address,
      usage: await collectTerminal(terminal, context),
    })),
  );
  const output: Record<string, AgentUsage> = {};
  for (const { id, usage } of results) {
    if (usage !== undefined) output[id] = usage;
  }
  return { terminals: output };
}
