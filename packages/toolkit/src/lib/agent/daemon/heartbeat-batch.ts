import type { HostVitals } from "@shepherdjerred/agent-identity/schema";
import {
  RECOVERED_SHELL_EXIT_REASON,
  type HeartbeatBatchOutput,
  type HeartbeatEntry,
  type VanishedTerminal,
} from "@shepherdjerred/agent-identity/registry-contract";
import { AgentsRegistryError } from "@shepherdjerred/agent-identity/client";
import { z } from "zod";
import type { AgentsClient } from "#lib/agent/client.ts";
import {
  buildHeartbeatEntry,
  buildWorktreePayload,
  matchSessionForTerminal,
  matchWorktreeForTerminal,
} from "#lib/agent/daemon-entry.ts";
import {
  isShellProgram,
  type HerdrClient,
  type HerdrLocation,
  type HerdrTerminal,
} from "#lib/agent/herdr.ts";
import {
  probeTerminalWorktree,
  type GitWorktreeProbe,
} from "#lib/agent/daemon/worktree-probe.ts";
import { sampleHostVitals } from "#lib/agent/daemon/host-vitals.ts";
import type {
  DaemonTerminalSnapshot,
  LocalSessionRecord,
  LocalWorktreeRecord,
} from "#lib/agent/state.ts";

export type HostVitalsSamplerContext = {
  readonly machineId: string;
  readonly hostname: string;
  readonly platform: string;
  readonly now: Date;
};

export type HostVitalsSampler = (
  context: HostVitalsSamplerContext,
) => Promise<HostVitals | undefined> | HostVitals | undefined;

export async function detectBareShells(
  terminals: readonly HerdrTerminal[],
  herdr: Pick<HerdrClient, "bareShells">,
  warnings: string[],
): Promise<Set<string>> {
  if (!terminals.some((terminal) => isShellProgram(terminal.app))) {
    return new Set<string>();
  }
  try {
    return await herdr.bareShells();
  } catch (error: unknown) {
    warnings.push(
      `Could not verify Herdr shell recovery: ${error instanceof Error ? error.message : String(error)}`,
    );
    return new Set<string>();
  }
}

export async function collectEntries(params: {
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

export function reconcileTerminals(params: {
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

export async function resolveHostVitals(params: {
  readonly sampleVitals: HostVitalsSampler | null | undefined;
  readonly machineId: string;
  readonly hostname: string;
  readonly platform: string;
  readonly now: Date;
  readonly warnings: string[];
}): Promise<HostVitals | undefined> {
  if (params.sampleVitals === null) return undefined;
  try {
    if (params.sampleVitals !== undefined) {
      return await params.sampleVitals({
        machineId: params.machineId,
        hostname: params.hostname,
        platform: params.platform,
        now: params.now,
      });
    }
    return sampleHostVitals({
      machineId: params.machineId,
      hostname: params.hostname,
      platform: params.platform,
      now: params.now,
    }).vitals;
  } catch (error: unknown) {
    params.warnings.push(
      `Could not sample host vitals: ${error instanceof Error ? error.message : String(error)}`,
    );
    return undefined;
  }
}

const RejectedHostVitalsSchema = z
  .array(
    z.object({
      code: z.literal("unrecognized_keys"),
      keys: z.tuple([z.literal("memoryPressure")]),
      path: z.tuple([z.literal("hostVitals")]),
    }),
  )
  .min(1);

/**
 * Whether a server that predates `memoryPressure` refused the batch only for
 * carrying it. Its strict schema rejects the whole batch, heartbeats included,
 * so every agent on this host would otherwise go stale until it is deployed.
 */
function rejectedMemoryPressure(error: unknown): boolean {
  if (!(error instanceof AgentsRegistryError) || error.status !== 400) {
    return false;
  }
  try {
    return RejectedHostVitalsSchema.safeParse(JSON.parse(error.message))
      .success;
  } catch {
    return false;
  }
}

export async function sendHeartbeatBatchIfNeeded(params: {
  readonly client: Pick<AgentsClient, "heartbeatBatch">;
  readonly entries: readonly HeartbeatEntry[];
  readonly vanishedTerminals: readonly VanishedTerminal[];
  readonly hostVitals: HostVitals | undefined;
  readonly observedAt: string;
}): Promise<HeartbeatBatchOutput | null> {
  const { client, entries, vanishedTerminals, hostVitals, observedAt } = params;
  if (
    hostVitals === undefined &&
    entries.length === 0 &&
    vanishedTerminals.length === 0
  ) {
    return null;
  }
  const send = (vitals: HostVitals | undefined) =>
    client.heartbeatBatch({
      entries: [...entries],
      ...(vanishedTerminals.length === 0
        ? {}
        : { vanishedTerminals: [...vanishedTerminals] }),
      ...(vitals === undefined ? {} : { hostVitals: vitals }),
      source: "agent-reporter",
      observedAt,
    });
  try {
    return await send(hostVitals);
  } catch (error: unknown) {
    if (hostVitals === undefined || !rejectedMemoryPressure(error)) throw error;
    const { memoryPressure: _unsupported, ...supported } = hostVitals;
    return send(supported);
  }
}
