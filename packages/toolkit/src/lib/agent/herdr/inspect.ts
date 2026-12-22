import os from "node:os";
import type { AgentOwnership } from "@shepherdjerred/agent-identity/ownership-contract";
import type {
  AgentProfile,
  AgentRecord,
} from "@shepherdjerred/agent-identity/registry-contract";
import { AgentKeySchema } from "@shepherdjerred/agent-identity/schema";
import type { AgentsClient } from "#lib/agent/client.ts";
import {
  defaultAgentRunner,
  type AgentCommandRunner,
} from "#lib/agent/herdr.ts";
import {
  parseRemoteTerminalTarget,
  resolveHerdrMachineAliases,
} from "#lib/agent/herdr/machine-aliases.ts";
import { nonEmpty, tryMachineId } from "#lib/agent/identity-subagent.ts";
import { readAgentUsage } from "#lib/agent/usage.ts";
import {
  LocalTerminalIdSchema,
  type AgentUsage,
  type AgentUsageLimit,
} from "#lib/agent/usage-types.ts";

export type AgentInspectClient = Pick<
  AgentsClient,
  "resolveTarget" | "byKey" | "ownership"
>;

export type AgentInspectLiveUsage = Omit<AgentUsage, "sessionId">;

export type AgentInspectLiveInfo = {
  readonly terminalId: string | null;
  readonly contextUsedPercent: number | null;
  readonly effort: string | null;
  readonly effortSource: "live" | "launch" | null;
  readonly model: string | null;
  readonly modelSource: "live" | "launch" | null;
  readonly costUsd: number | null;
  readonly costKind: AgentUsage["costKind"] | null;
  readonly costScope: AgentUsage["costScope"] | null;
  readonly limits: readonly AgentUsageLimit[];
  readonly usage: AgentInspectLiveUsage | null;
};

export type AgentInspectResult = {
  readonly target: string;
  readonly matchedVia: string;
  readonly local: boolean;
  readonly agent: AgentRecord;
  readonly profile: AgentProfile;
  readonly ownership: AgentOwnership;
  readonly live: AgentInspectLiveInfo;
};

export type AgentInspectDeps = {
  readonly client: AgentInspectClient;
  readonly readUsage?:
    | ((
        ids: readonly string[],
      ) => Promise<{ terminals: Record<string, AgentUsage> }>)
    | undefined;
  readonly hostname?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly runner?: AgentCommandRunner | undefined;
  readonly resolveMachineAliases?:
    | ((machine: string) => Promise<readonly string[]>)
    | undefined;
};

function isBetterResolvedCandidate(
  candidate: AgentRecord,
  existing: AgentRecord | null,
): boolean {
  if (existing === null) return true;
  const candidateLive = candidate.status !== "ended";
  const existingLive = existing.status !== "ended";
  if (candidateLive !== existingLive) return candidateLive;
  return candidate.lastHeartbeatAt > existing.lastHeartbeatAt;
}

function addNormalizedId(set: Set<string>, raw: string | null | undefined) {
  const value = nonEmpty(raw);
  if (value === undefined) return;
  set.add(value.toLowerCase());
  const normalized = tryMachineId(value);
  if (normalized !== undefined) set.add(normalized);
}

function localHostIdentifiers(
  hostname: string,
  env: Readonly<Record<string, string | undefined>>,
): ReadonlySet<string> {
  const ids = new Set<string>();
  addNormalizedId(ids, hostname);
  addNormalizedId(ids, env["AGENT_MACHINE_ID"]);
  addNormalizedId(ids, env["HERDR_CORE_ID"]);
  addNormalizedId(ids, env["HC_CORE_ID"]);
  return ids;
}

function parseAddressParts(hcAddress: string | null): {
  readonly coreId: string | null;
  readonly terminalId: string | null;
} {
  const value = nonEmpty(hcAddress);
  if (value === undefined) return { coreId: null, terminalId: null };
  const uriMatch = /^hc:\/\/([^/\s]+)(?:\/([^/\s]+))?/iu.exec(value);
  if (uriMatch?.[1] !== undefined) {
    return {
      coreId: uriMatch[1],
      terminalId: uriMatch[2] ?? null,
    };
  }
  const slash = value.indexOf("/");
  if (slash !== -1) {
    return {
      coreId: value.slice(0, slash),
      terminalId: value.slice(slash + 1),
    };
  }
  return { coreId: null, terminalId: value };
}

function resolveLocalTerminal(
  agent: AgentRecord,
  hostname: string,
  env: Readonly<Record<string, string | undefined>>,
): { readonly local: boolean; readonly terminalId: string | null } {
  const fromAddress = parseAddressParts(agent.hcAddress);
  const rawTerminal = nonEmpty(agent.hcTerminal) ?? fromAddress.terminalId;
  const parsedTerminal = LocalTerminalIdSchema.safeParse(rawTerminal);
  if (!parsedTerminal.success) {
    return { local: false, terminalId: null };
  }
  const agentCore =
    fromAddress.coreId ??
    nonEmpty(agent.herdrCoreId) ??
    nonEmpty(agent.machineId) ??
    nonEmpty(agent.hostname);
  if (agentCore === undefined) {
    return { local: false, terminalId: parsedTerminal.data };
  }
  const localIds = localHostIdentifiers(hostname, env);
  const normalizedCore = tryMachineId(agentCore);
  const isLocal =
    localIds.has(agentCore.toLowerCase()) ||
    (normalizedCore !== undefined && localIds.has(normalizedCore));
  return { local: isLocal, terminalId: parsedTerminal.data };
}

function isConsistentLiveUsage(agent: AgentRecord, usage: AgentUsage): boolean {
  if (agent.harness !== null && usage.provider !== agent.harness) {
    return false;
  }
  if (
    agent.sessionId !== null &&
    usage.sessionId !== undefined &&
    usage.sessionId !== agent.sessionId
  ) {
    return false;
  }
  return true;
}

function sanitizeLiveUsage(
  usage: AgentUsage | null,
): AgentInspectLiveUsage | null {
  if (usage === null) return null;
  const { sessionId: _sessionId, ...rest } = usage;
  return rest;
}

function mergeAgentWithLive(
  agent: AgentRecord,
  liveUsage: AgentUsage | null,
): AgentRecord {
  if (liveUsage === null) return agent;
  const nextModel =
    liveUsage.model !== undefined &&
    (liveUsage.modelSource === "live" || agent.model === null)
      ? liveUsage.model
      : agent.model;
  const nextEffort =
    liveUsage.effort !== undefined &&
    (liveUsage.effortSource === "live" || agent.effort === null)
      ? liveUsage.effort
      : agent.effort;
  return { ...agent, model: nextModel, effort: nextEffort };
}

function resolveLocalCore(
  hostname: string,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  return (
    nonEmpty(env["HERDR_CORE_ID"]) ??
    nonEmpty(env["HC_CORE_ID"]) ??
    nonEmpty(env["AGENT_MACHINE_ID"]) ??
    tryMachineId(hostname)
  );
}

async function resolveRemoteTarget(
  client: AgentInspectClient,
  target: string,
  resolveMachineAliases: (machine: string) => Promise<readonly string[]>,
): Promise<{ readonly key: string; readonly matchedVia: string } | null> {
  const remote = parseRemoteTerminalTarget(target);
  if (remote === null) return null;
  const aliases = await resolveMachineAliases(remote.machine);
  if (aliases.length === 0) return null;
  const probeTargets = [
    ...aliases.map((alias) => `${alias}/${remote.terminalId}`),
    target,
  ];
  const probes = await Promise.all(
    probeTargets.map((probeTarget) =>
      client.resolveTarget({ target: probeTarget }),
    ),
  );
  let best: {
    readonly agent: AgentRecord;
    readonly matchedVia: string;
  } | null = null;
  for (const probe of probes) {
    if (
      probe.primaryAgent !== null &&
      isBetterResolvedCandidate(probe.primaryAgent, best?.agent ?? null)
    ) {
      best = { agent: probe.primaryAgent, matchedVia: probe.matchedVia };
    }
  }
  return best === null
    ? null
    : { key: best.agent.key, matchedVia: best.matchedVia };
}

type ResolveTargetKeyInput = {
  readonly client: AgentInspectClient;
  readonly target: string;
  readonly hostname: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly resolveMachineAliases: (
    machine: string,
  ) => Promise<readonly string[]>;
};

async function resolveTargetKey(
  input: ResolveTargetKeyInput,
): Promise<{ readonly key: string; readonly matchedVia: string }> {
  const { client, target, hostname, env, resolveMachineAliases } = input;
  if (LocalTerminalIdSchema.safeParse(target).success) {
    const localCore = resolveLocalCore(hostname, env);
    if (localCore !== undefined) {
      const qualified = await client.resolveTarget({
        target: `${localCore}/${target}`,
      });
      if (qualified.primaryAgent !== null) {
        return {
          key: qualified.primaryAgent.key,
          matchedVia: qualified.matchedVia,
        };
      }
    }
  }
  const remoteMatch = await resolveRemoteTarget(
    client,
    target,
    resolveMachineAliases,
  );
  if (remoteMatch !== null) return remoteMatch;
  const initial = await client.resolveTarget({ target });
  if (initial.primaryAgent !== null) {
    return { key: initial.primaryAgent.key, matchedVia: initial.matchedVia };
  }
  if (AgentKeySchema.safeParse(target).success) {
    return { key: target, matchedVia: "agent_key" };
  }
  throw new Error(`No agent found for target "${target}"`);
}

async function probeLocalUsage(
  agent: AgentRecord,
  terminalId: string,
  readUsage: (
    ids: readonly string[],
  ) => Promise<{ terminals: Record<string, AgentUsage> }>,
): Promise<AgentUsage | null> {
  try {
    const result = await readUsage([terminalId]);
    const candidate = result.terminals[terminalId];
    if (candidate === undefined || !isConsistentLiveUsage(agent, candidate)) {
      return null;
    }
    return candidate;
  } catch {
    return null;
  }
}

function buildLiveInfo(
  terminalId: string | null,
  mergedAgent: AgentRecord,
  liveUsage: AgentUsage | null,
): AgentInspectLiveInfo {
  if (liveUsage === null) {
    return {
      terminalId,
      contextUsedPercent: null,
      effort: mergedAgent.effort ?? null,
      effortSource: null,
      model: mergedAgent.model ?? null,
      modelSource: null,
      costUsd: null,
      costKind: null,
      costScope: null,
      limits: [],
      usage: null,
    };
  }
  return {
    terminalId,
    contextUsedPercent: liveUsage.contextUsedPercent ?? null,
    effort: liveUsage.effort ?? mergedAgent.effort ?? null,
    effortSource: liveUsage.effortSource ?? null,
    model: liveUsage.model ?? mergedAgent.model ?? null,
    modelSource: liveUsage.modelSource ?? null,
    costUsd: liveUsage.costUsd ?? null,
    costKind: liveUsage.costKind ?? null,
    costScope: liveUsage.costScope ?? null,
    limits: liveUsage.limits ?? [],
    usage: sanitizeLiveUsage(liveUsage),
  };
}

export async function agentInspect(
  deps: AgentInspectDeps,
  target: string,
): Promise<AgentInspectResult> {
  const hostname = deps.hostname ?? os.hostname();
  const env = deps.env ?? Bun.env;
  const runner = deps.runner ?? defaultAgentRunner;
  const resolveMachineAliases =
    deps.resolveMachineAliases ??
    ((machine) => resolveHerdrMachineAliases(machine, runner));
  const { key, matchedVia } = await resolveTargetKey({
    client: deps.client,
    target,
    hostname,
    env,
    resolveMachineAliases,
  });
  const [profile, ownership] = await Promise.all([
    deps.client.byKey({ key }),
    deps.client.ownership({ key }),
  ]);
  const { local, terminalId } = resolveLocalTerminal(
    profile.agent,
    hostname,
    env,
  );
  const liveUsage =
    local && terminalId !== null && profile.agent.status !== "ended"
      ? await probeLocalUsage(
          profile.agent,
          terminalId,
          deps.readUsage ?? readAgentUsage,
        )
      : null;
  const mergedAgent = mergeAgentWithLive(profile.agent, liveUsage);
  return {
    target,
    matchedVia,
    local,
    agent: mergedAgent,
    profile,
    ownership,
    live: buildLiveInfo(terminalId, mergedAgent, liveUsage),
  };
}
