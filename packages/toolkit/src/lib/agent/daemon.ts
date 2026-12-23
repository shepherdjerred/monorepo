import os from "node:os";
import path from "node:path";
import { normalizeMachineId } from "@shepherdjerred/agent-identity/detect";
import {
  HOMEBREW_JOB_PATH,
  selfArgv,
  type LaunchAgentSpec,
} from "#lib/launchd.ts";
import type { AgentsClient } from "./client.ts";
import {
  RECOVERED_SHELL_EXIT_REASON,
  type HeartbeatBatchOutput,
  type HeartbeatEntry,
  type VanishedTerminal,
} from "@shepherdjerred/agent-identity/registry-contract";
import {
  buildHeartbeatEntry,
  buildWorktreePayload,
  CodexRestartIdentitySchema,
  isLocalHerdrTerminal,
  matchSessionForTerminal,
  matchWorktreeForTerminal,
  normalizeCodexIdentities,
  type ProbedWorktree,
} from "./daemon-entry.ts";
import {
  isShellProgram,
  type HerdrClient,
  type HerdrLocation,
  type HerdrTerminal,
} from "./herdr.ts";
import { syncLocalPlansIfSupported } from "./daemon/plans-sync.ts";
import { readUsageSessionRecords } from "./daemon/usage-sessions.ts";
import {
  defaultAgentReporterPaths,
  LocalSessionRecordSchema,
  LocalWorktreeRecordSchema,
  persistDaemonState,
  readDaemonState,
  readJsonDirectory,
  type AgentReporterPaths,
  type DaemonTerminalSnapshot,
  type LocalSessionRecord,
  type LocalWorktreeRecord,
} from "./state.ts";

export const AGENT_DAEMON_LABEL = "com.jerred.agent-reporter";
export const DEFAULT_AGENT_DAEMON_INTERVAL_SEC = 20;

export type GitWorktreeProbe = (cwd: string) => Promise<ProbedWorktree | null>;

export type AgentDaemonClient = Pick<AgentsClient, "heartbeatBatch"> &
  Partial<Pick<AgentsClient, "upsertPlan">>;

export type AgentDaemonDeps = {
  readonly herdr: Pick<HerdrClient, "list" | "locations" | "bareShells"> &
    Partial<Pick<HerdrClient, "terminalEnded">>;
  readonly client: AgentDaemonClient;
  readonly paths?: AgentReporterPaths | undefined;
  readonly hostname?: string | undefined;
  readonly machineId?: string | undefined;
  readonly platform?: string | undefined;
  readonly now?: (() => Date) | undefined;
  readonly gitProbe?: GitWorktreeProbe | null | undefined;
};

export type AgentDaemonTickReport = {
  readonly observedAt: string;
  readonly terminalsScanned: number;
  readonly entriesSent: number;
  readonly vanishedCount: number;
  readonly plansUploaded: number;
  readonly batchResult: HeartbeatBatchOutput | null;
  readonly warnings: readonly string[];
};

export function agentDaemonLaunchAgent(
  paths: AgentReporterPaths = defaultAgentReporterPaths(),
  intervalSec = DEFAULT_AGENT_DAEMON_INTERVAL_SEC,
): LaunchAgentSpec {
  return {
    label: AGENT_DAEMON_LABEL,
    plistPath: paths.launchAgent,
    programArguments: selfArgv([
      "agent",
      "daemon",
      "run",
      "--interval-sec",
      String(intervalSec),
    ]),
    logsDir: paths.logsDir,
    keepAlive: true,
    environment: {
      PATH: `${path.posix.join(paths.home, ".local", "bin")}:${HOMEBREW_JOB_PATH}`,
    },
  };
}

function tryMachineId(host: string): string {
  try {
    return normalizeMachineId(host);
  } catch {
    return "unknown";
  }
}

export const defaultGitWorktreeProbe: GitWorktreeProbe = (cwd) => {
  const runGit = (args: string[]): string | undefined => {
    const res = Bun.spawnSync(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    return res.exitCode === 0
      ? res.stdout.toString().trim() || undefined
      : undefined;
  };
  const wtPath = runGit(["rev-parse", "--show-toplevel"]);
  if (wtPath === undefined) return Promise.resolve(null);
  const branch = runGit(["branch", "--show-current"]);
  const headSha = runGit(["rev-parse", "HEAD"]);
  const remoteUrl = runGit(["remote", "get-url", "origin"]);
  const statusOut = runGit(["status", "--porcelain"]);
  const repoMatch =
    remoteUrl === undefined
      ? null
      : /[:/]([^/\s]+\/[^/\s]+?)(?:\.git)?$/u.exec(remoteUrl);
  return Promise.resolve({
    path: wtPath,
    ...(repoMatch?.[1] === undefined ? {} : { repo: repoMatch[1] }),
    ...(branch === undefined ? {} : { branch }),
    ...(headSha === undefined ? {} : { headSha }),
    dirty: statusOut !== undefined && statusOut.length > 0,
  });
};

async function probeTerminalWorktree(
  terminal: HerdrTerminal,
  localWorktree: LocalWorktreeRecord | undefined,
  probe: GitWorktreeProbe | null,
): Promise<ProbedWorktree | null> {
  if (localWorktree !== undefined || probe === null || terminal.cwd === null) {
    return null;
  }
  try {
    return await probe(terminal.cwd);
  } catch {
    return null;
  }
}

async function collectEntries(params: {
  readonly terminals: readonly HerdrTerminal[];
  readonly bareShells: ReadonlySet<string>;
  readonly locations: ReadonlyMap<string, HerdrLocation>;
  readonly sessions: readonly LocalSessionRecord[];
  readonly worktrees: readonly LocalWorktreeRecord[];
  readonly probe: GitWorktreeProbe | null;
  readonly host: string;
  readonly machineId: string;
  readonly platform: string;
  readonly observedAt: string;
}) {
  const entries: HeartbeatEntry[] = [];
  const liveSnapshots: DaemonTerminalSnapshot[] = [];

  for (const terminal of params.terminals) {
    if (params.bareShells.has(terminal.address)) continue;
    const session = matchSessionForTerminal(terminal, params.sessions);
    const localWorktree = matchWorktreeForTerminal(terminal, params.worktrees);
    const probed = await probeTerminalWorktree(
      terminal,
      localWorktree,
      params.probe,
    );
    const worktree = buildWorktreePayload({
      host: params.host,
      machineId: params.machineId,
      localRecord: localWorktree,
      probed,
    });
    const entry = buildHeartbeatEntry({
      terminal,
      location: params.locations.get(terminal.address),
      session,
      worktree,
      host: params.host,
      machineId: params.machineId,
      platform: params.platform,
      observedAt: params.observedAt,
      terminals: params.terminals,
      sessions: params.sessions,
    });
    if (entry !== null) {
      const coreId =
        session?.herdrCoreId ?? terminal.machine ?? params.machineId;
      entries.push(entry);
      liveSnapshots.push({
        herdrCoreId: coreId,
        hcTerminal: terminal.bare,
        hcAddress: terminal.address,
        agentKey: entry.agent.key,
      });
    }
  }
  return { entries, liveSnapshots };
}

function reconcileTerminals(params: {
  readonly previous: readonly DaemonTerminalSnapshot[];
  readonly liveSnapshots: readonly DaemonTerminalSnapshot[];
  readonly terminals: readonly HerdrTerminal[];
  readonly bareShells: ReadonlySet<string>;
}) {
  const { previous, liveSnapshots, terminals, bareShells } = params;
  const observed = new Set(terminals.map((terminal) => terminal.address));
  const reported = new Set(liveSnapshots.map((snapshot) => snapshot.hcAddress));
  const nextSnapshots = [...liveSnapshots];
  const vanishedTerminals: VanishedTerminal[] = [];
  for (const { hcAddress, hcTerminal, herdrCoreId, agentKey } of previous) {
    // Ignore legacy remote-peer entries; each peer runs its own agent-reporter.
    if (hcAddress.includes("/") || reported.has(hcAddress)) continue;
    if (agentKey !== undefined && bareShells.has(hcAddress)) {
      vanishedTerminals.push({
        herdrCoreId,
        hcTerminal,
        recoveredAgentKey: agentKey,
        reason: RECOVERED_SHELL_EXIT_REASON,
      });
    } else if (observed.has(hcAddress)) {
      nextSnapshots.push({ hcAddress, hcTerminal, herdrCoreId, agentKey });
    } else {
      vanishedTerminals.push({
        herdrCoreId,
        hcTerminal,
        reason: "terminal_vanished",
      });
    }
  }
  return { vanishedTerminals, nextSnapshots };
}

export async function runAgentDaemonOnce(
  deps: AgentDaemonDeps,
): Promise<AgentDaemonTickReport> {
  const paths = deps.paths ?? defaultAgentReporterPaths();
  const host = deps.hostname ?? os.hostname();
  const machineId = deps.machineId ?? tryMachineId(host);
  const platform = deps.platform ?? process.platform;
  const observedAt = (deps.now ?? (() => new Date()))().toISOString();
  const probe =
    deps.gitProbe === undefined ? defaultGitWorktreeProbe : deps.gitProbe;
  const warnings: string[] = [];

  const [
    { terminals: listedTerminals },
    locations,
    rawSessions,
    rawCodex,
    usageSessions,
    worktrees,
    previous,
  ] = await Promise.all([
    deps.herdr.list(),
    deps.herdr.locations().catch(() => new Map<string, HerdrLocation>()),
    readJsonDirectory(paths.sessionsDir, LocalSessionRecordSchema),
    readJsonDirectory(
      paths.codexRestartIdentitiesDir,
      CodexRestartIdentitySchema,
    ),
    readUsageSessionRecords(path.join(paths.root, "usage")),
    readJsonDirectory(paths.worktreesDir, LocalWorktreeRecordSchema),
    readDaemonState(paths.daemonStateFile),
  ]);

  const terminals = listedTerminals.filter((terminal) =>
    isLocalHerdrTerminal(terminal),
  );

  let bareShells = new Set<string>();
  if (terminals.some((terminal) => isShellProgram(terminal.app))) {
    try {
      bareShells = await deps.herdr.bareShells();
    } catch (error: unknown) {
      warnings.push(
        `Could not verify Herdr shell recovery: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const sessions = [
    ...rawSessions,
    ...normalizeCodexIdentities(rawCodex),
    ...usageSessions,
  ];
  const { entries, liveSnapshots } = await collectEntries({
    terminals,
    bareShells,
    locations,
    sessions,
    worktrees,
    probe,
    host,
    machineId,
    platform,
    observedAt,
  });

  const { vanishedTerminals, nextSnapshots } = reconcileTerminals({
    previous: previous?.liveTerminals ?? [],
    liveSnapshots,
    terminals,
    bareShells,
  });

  let batchResult: HeartbeatBatchOutput | null = null;
  if (entries.length > 0 || vanishedTerminals.length > 0) {
    batchResult = await deps.client.heartbeatBatch({
      entries,
      ...(vanishedTerminals.length === 0 ? {} : { vanishedTerminals }),
      source: "agent-reporter",
      observedAt,
    });
  }

  const { plansUploaded, uploadedPlans } = await syncLocalPlansIfSupported({
    upsertPlan: deps.client.upsertPlan?.bind(deps.client),
    plansFile: paths.plansFile,
    machineId,
    previousUploaded: previous?.uploadedPlans,
    observedAt,
    warnings,
  });

  await persistDaemonState({
    filePath: paths.daemonStateFile,
    observedAt,
    liveTerminals: nextSnapshots,
    uploadedPlans,
    warnings,
  });

  return {
    observedAt,
    terminalsScanned: terminals.length,
    entriesSent: entries.length,
    vanishedCount: vanishedTerminals.length,
    plansUploaded,
    batchResult,
    warnings,
  };
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export async function runAgentDaemonLoop(
  deps: AgentDaemonDeps,
  options: {
    readonly intervalSec?: number | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly onTick?: ((report: AgentDaemonTickReport) => void) | undefined;
    readonly onError?: ((error: unknown) => void) | undefined;
  } = {},
): Promise<void> {
  const sec = options.intervalSec ?? DEFAULT_AGENT_DAEMON_INTERVAL_SEC;
  const intervalMs = Math.max(1000, sec * 1000);
  const controller = new AbortController();
  const stop = (): void => {
    controller.abort();
  };
  options.signal?.addEventListener("abort", stop, { once: true });
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    while (!controller.signal.aborted) {
      try {
        options.onTick?.(await runAgentDaemonOnce(deps));
      } catch (error: unknown) {
        options.onError?.(error);
      }
      await sleepAbortable(intervalMs, controller.signal);
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    options.signal?.removeEventListener("abort", stop);
  }
}
