import os from "node:os";
import path from "node:path";
import { normalizeMachineId } from "@shepherdjerred/agent-identity/detect";
import { createDaemonErrorReporter } from "@shepherdjerred/console-server";
import {
  HOMEBREW_JOB_PATH,
  selfArgv,
  type LaunchAgentSpec,
} from "#lib/launchd.ts";
import type { AgentsClient } from "./client.ts";
import type { HeartbeatBatchOutput } from "@shepherdjerred/agent-identity/registry-contract";
import {
  CodexRestartIdentitySchema,
  isLocalHerdrTerminal,
  normalizeCodexIdentities,
} from "./daemon-entry.ts";
import type { HerdrClient, HerdrLocation } from "./herdr.ts";
import { createHostVitalsSampler } from "./daemon/host-vitals.ts";
import {
  collectEntries,
  detectBareShells,
  reconcileTerminals,
  resolveHostVitals,
  sendHeartbeatBatchIfNeeded,
  type HostVitalsSampler,
} from "./daemon/heartbeat-batch.ts";
import { syncLocalPlansIfSupported } from "./daemon/plans-sync.ts";
import {
  syncMainRepoIfDue,
  type MainRepoSyncResult,
} from "./daemon/repo-sync.ts";
import { readUsageSessionRecords } from "./daemon/usage-sessions.ts";
import { deliverPendingWakeupsIfSupported } from "./daemon/wakeups-delivery.ts";
import {
  defaultGitWorktreeProbe,
  type GitWorktreeProbe,
} from "./daemon/worktree-probe.ts";
import {
  defaultAgentReporterPaths,
  LocalSessionRecordSchema,
  LocalWorktreeRecordSchema,
  persistDaemonState,
  readDaemonState,
  readJsonDirectory,
  type AgentReporterPaths,
} from "./state.ts";

export const AGENT_DAEMON_LABEL = "com.jerred.agent-reporter";
export const DEFAULT_AGENT_DAEMON_INTERVAL_SEC = 20;
const daemonErrors = createDaemonErrorReporter("toolkit-agent-reporter");

export type AgentDaemonClient = Pick<AgentsClient, "heartbeatBatch"> &
  Partial<
    Pick<AgentsClient, "upsertPlan" | "claimPendingWakeups" | "ackWakeup">
  >;

export type AgentDaemonDeps = {
  readonly herdr: Pick<HerdrClient, "list" | "locations" | "bareShells"> &
    Partial<Pick<HerdrClient, "terminalEnded" | "send" | "get">>;
  readonly client: AgentDaemonClient;
  readonly paths?: AgentReporterPaths | undefined;
  readonly hostname?: string | undefined;
  readonly machineId?: string | undefined;
  readonly platform?: string | undefined;
  readonly now?: (() => Date) | undefined;
  readonly gitProbe?: GitWorktreeProbe | null | undefined;
  readonly sampleVitals?: HostVitalsSampler | null | undefined;
  readonly syncMainRepo?:
    | ((
        lastSyncedAt: string | undefined,
        now: Date,
      ) => Promise<MainRepoSyncResult>)
    | null
    | undefined;
};

export type AgentDaemonTickReport = {
  readonly observedAt: string;
  readonly terminalsScanned: number;
  readonly entriesSent: number;
  readonly vanishedCount: number;
  readonly plansUploaded: number;
  readonly wakeupsDelivered: number;
  readonly wakeupsSuppressed: number;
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

async function runMainRepoSyncStep(params: {
  readonly syncMainRepo: AgentDaemonDeps["syncMainRepo"];
  readonly previousSyncedAt: string | undefined;
  readonly now: Date;
  readonly warnings: string[];
}): Promise<string | undefined> {
  if (params.syncMainRepo === null) return params.previousSyncedAt;
  try {
    const syncResult =
      params.syncMainRepo === undefined
        ? await syncMainRepoIfDue({
            lastSyncedAt: params.previousSyncedAt,
            now: params.now,
          })
        : await params.syncMainRepo(params.previousSyncedAt, params.now);
    if (syncResult.status === "error" && syncResult.detail !== undefined) {
      params.warnings.push(`Main repo sync failed: ${syncResult.detail}`);
    }
    return syncResult.lastSyncedAt;
  } catch (error: unknown) {
    params.warnings.push(
      `Main repo sync failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return params.previousSyncedAt;
  }
}

export async function runAgentDaemonOnce(
  deps: AgentDaemonDeps,
): Promise<AgentDaemonTickReport> {
  const paths = deps.paths ?? defaultAgentReporterPaths();
  const host = deps.hostname ?? os.hostname();
  const machineId = deps.machineId ?? tryMachineId(host);
  const platform = deps.platform ?? process.platform;
  const observedDate = (deps.now ?? (() => new Date()))();
  const observedAt = observedDate.toISOString();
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

  const bareShells = await detectBareShells(terminals, deps.herdr, warnings);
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

  const hostVitals = await resolveHostVitals({
    sampleVitals: deps.sampleVitals,
    machineId,
    hostname: host,
    platform,
    now: observedDate,
    warnings,
  });
  const batchResult = await sendHeartbeatBatchIfNeeded({
    client: deps.client,
    entries,
    vanishedTerminals,
    hostVitals,
    observedAt,
  });

  const { plansUploaded, uploadedPlans } = await syncLocalPlansIfSupported({
    upsertPlan: deps.client.upsertPlan?.bind(deps.client),
    plansFile: paths.plansFile,
    machineId,
    previousUploaded: previous?.uploadedPlans,
    observedAt,
    warnings,
  });

  const { wakeupsDelivered, wakeupsSuppressed } =
    await deliverPendingWakeupsIfSupported({
      hostname: host,
      machineId,
      terminals,
      bareShells,
      liveSnapshots,
      herdr: deps.herdr,
      client: deps.client,
      warnings,
    });

  const lastMainRepoSyncAt = await runMainRepoSyncStep({
    syncMainRepo: deps.syncMainRepo,
    previousSyncedAt: previous?.lastMainRepoSyncAt,
    now: observedDate,
    warnings,
  });

  await persistDaemonState({
    filePath: paths.daemonStateFile,
    observedAt,
    liveTerminals: nextSnapshots,
    uploadedPlans,
    lastMainRepoSyncAt,
    warnings,
  });

  return {
    observedAt,
    terminalsScanned: terminals.length,
    entriesSent: entries.length,
    vanishedCount: vanishedTerminals.length,
    plansUploaded,
    wakeupsDelivered,
    wakeupsSuppressed,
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
    /** Must return at once and never throw; see `createFleetHeartbeatSchedule`. */
    readonly fleetHeartbeat?: (() => void) | undefined;
  } = {},
): Promise<void> {
  const sec = options.intervalSec ?? DEFAULT_AGENT_DAEMON_INTERVAL_SEC;
  daemonErrors.init("agent-reporter");
  const intervalMs = Math.max(1000, sec * 1000);
  const loopDeps: AgentDaemonDeps =
    deps.sampleVitals === undefined
      ? { ...deps, sampleVitals: createHostVitalsSampler() }
      : deps;
  const controller = new AbortController();
  const stop = (): void => {
    controller.abort();
  };
  options.signal?.addEventListener("abort", stop, { once: true });
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    while (!controller.signal.aborted) {
      options.fleetHeartbeat?.();
      try {
        // Not `onTick?.(await ...)`: without an onTick that skips the tick itself.
        const report = await runAgentDaemonOnce(loopDeps);
        options.onTick?.(report);
      } catch (error: unknown) {
        daemonErrors.report(error, "tick");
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
