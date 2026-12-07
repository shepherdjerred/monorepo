import os from "node:os";
import path from "node:path";
import { normalizeMachineId } from "@shepherdjerred/agent-identity/detect";
import {
  HOMEBREW_JOB_PATH,
  selfArgv,
  type LaunchAgentSpec,
} from "#lib/launchd.ts";
import type { AgentsClient } from "./client.ts";
import type {
  HeartbeatBatchOutput,
  HeartbeatEntry,
  VanishedTerminal,
} from "@shepherdjerred/agent-identity/registry-contract";
import {
  buildHeartbeatEntry,
  buildWorktreePayload,
  CodexRestartIdentitySchema,
  matchSessionForTerminal,
  matchWorktreeForTerminal,
  normalizeCodexIdentities,
  type ProbedWorktree,
} from "./daemon-entry.ts";
import type { HerdrClient, HerdrLocation, HerdrTerminal } from "./herdr.ts";
import {
  defaultAgentReporterPaths,
  LocalSessionRecordSchema,
  LocalWorktreeRecordSchema,
  readDaemonState,
  readJsonDirectory,
  writeDaemonState,
  type AgentReporterPaths,
  type DaemonTerminalSnapshot,
  type LocalSessionRecord,
  type LocalWorktreeRecord,
} from "./state.ts";

export const AGENT_DAEMON_LABEL = "com.jerred.agent-reporter";
export const DEFAULT_AGENT_DAEMON_INTERVAL_SEC = 20;

export type GitWorktreeProbe = (cwd: string) => Promise<ProbedWorktree | null>;

export type AgentDaemonClient = Pick<AgentsClient, "heartbeatBatch">;

export type AgentDaemonDeps = {
  readonly herdr: Pick<HerdrClient, "list" | "locations">;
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
      PATH: `${path.join(paths.home, ".local", "bin")}:${HOMEBREW_JOB_PATH}`,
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

function terminalKey(coreId: string, bare: string): string {
  return `${coreId}::${bare}`;
}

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
  const liveSet = new Set<string>();

  for (const terminal of params.terminals) {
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
    });
    const coreId = session?.herdrCoreId ?? terminal.machine ?? params.machineId;
    liveSet.add(terminalKey(coreId, terminal.bare));
    if (entry !== null) {
      entries.push(entry);
      liveSnapshots.push({
        herdrCoreId: coreId,
        hcTerminal: terminal.bare,
        hcAddress: terminal.address,
        agentKey: entry.agent.key,
      });
    }
  }
  return { entries, liveSnapshots, liveSet };
}

function findVanishedTerminals(
  previous: readonly DaemonTerminalSnapshot[],
  liveSet: ReadonlySet<string>,
): VanishedTerminal[] {
  return previous
    .filter(
      (prev) => !liveSet.has(terminalKey(prev.herdrCoreId, prev.hcTerminal)),
    )
    .map((prev) => ({
      herdrCoreId: prev.herdrCoreId,
      hcTerminal: prev.hcTerminal,
      reason: "terminal_vanished",
    }));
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

  const [{ terminals }, locations, rawSessions, rawCodex, worktrees, previous] =
    await Promise.all([
      deps.herdr.list(),
      deps.herdr.locations().catch(() => new Map<string, HerdrLocation>()),
      readJsonDirectory(paths.sessionsDir, LocalSessionRecordSchema),
      readJsonDirectory(
        paths.codexRestartIdentitiesDir,
        CodexRestartIdentitySchema,
      ),
      readJsonDirectory(paths.worktreesDir, LocalWorktreeRecordSchema),
      readDaemonState(paths.daemonStateFile),
    ]);

  const sessions = [...rawSessions, ...normalizeCodexIdentities(rawCodex)];
  const { entries, liveSnapshots, liveSet } = await collectEntries({
    terminals,
    locations,
    sessions,
    worktrees,
    probe,
    host,
    machineId,
    platform,
    observedAt,
  });

  const vanishedTerminals = findVanishedTerminals(
    previous?.liveTerminals ?? [],
    liveSet,
  );

  let batchResult: HeartbeatBatchOutput | null = null;
  if (entries.length > 0 || vanishedTerminals.length > 0) {
    batchResult = await deps.client.heartbeatBatch({
      entries,
      ...(vanishedTerminals.length === 0 ? {} : { vanishedTerminals }),
      source: "agent-reporter",
      observedAt,
    });
  }

  try {
    await writeDaemonState(paths.daemonStateFile, {
      updatedAt: observedAt,
      liveTerminals: liveSnapshots,
    });
  } catch (error: unknown) {
    warnings.push(
      `Failed to persist daemon state: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  return {
    observedAt,
    terminalsScanned: terminals.length,
    entriesSent: entries.length,
    vanishedCount: vanishedTerminals.length,
    batchResult,
    warnings,
  };
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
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
  const intervalMs = Math.max(
    1000,
    (options.intervalSec ?? DEFAULT_AGENT_DAEMON_INTERVAL_SEC) * 1000,
  );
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
        const report = await runAgentDaemonOnce(deps);
        options.onTick?.(report);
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
