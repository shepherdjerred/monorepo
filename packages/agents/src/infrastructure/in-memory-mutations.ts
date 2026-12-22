import type {
  AgentEnvelope,
  AgentLink,
  AgentMetadata,
  AgentPlan,
  AgentRecord,
  AgentStatus,
  AgentWorktree,
  AgentWorktreeRemovedInput,
  ExtendedAgentLinkInput,
  HeartbeatBatchInput,
  HeartbeatWorktree,
  ListPlansInput,
  ListWorktreesInput,
  RegisterAgentOutput,
} from "#shared/contract.ts";
import { RECOVERED_SHELL_EXIT_REASON } from "@shepherdjerred/agent-identity/registry-contract";
import { extractMaterialState, mergeAgentMetadata } from "#domain/snapshot.ts";
import { isLiveAgentStatus } from "#domain/staleness.ts";
import { buildInitialAgentFields } from "#infrastructure/agent-fields.ts";
import type { StoredAgent } from "#infrastructure/in-memory-search.ts";
import type { UpsertPlanRecordInput } from "#infrastructure/repository.ts";

export function findLatestAgentIdForTerminal(
  agents: Iterable<StoredAgent>,
  coreId: string,
  terminalId: string,
): string | null {
  let latest: StoredAgent | null = null;
  for (const agent of agents) {
    if (agent.herdrCoreId !== coreId || agent.hcTerminal !== terminalId) {
      continue;
    }
    if (
      latest === null ||
      agent.lastHeartbeatAt.getTime() > latest.lastHeartbeatAt.getTime()
    ) {
      latest = agent;
    }
  }
  return latest?.id ?? null;
}

export function unchangedRegistration(agent: AgentRecord): RegisterAgentOutput {
  return { agent, created: false, snapshotRecorded: false, linksUpserted: 0 };
}

export function endAgentFromVanishedTerminal(
  agent: StoredAgent,
  vanished: NonNullable<HeartbeatBatchInput["vanishedTerminals"]>[number],
  batchTime: Date,
): ReturnType<typeof extractMaterialState> | null {
  const { recoveredAgentKey } = vanished;
  if (
    agent.herdrCoreId !== vanished.herdrCoreId ||
    agent.hcTerminal !== vanished.hcTerminal ||
    !isLiveAgentStatus(agent.status) ||
    (recoveredAgentKey !== undefined &&
      (agent.key !== recoveredAgentKey || agent.lastHeartbeatAt >= batchTime))
  ) {
    return null;
  }
  const previous = extractMaterialState(agent);
  agent.status = "ended";
  agent.endedAt = batchTime;
  agent.exitReason =
    recoveredAgentKey === undefined
      ? (vanished.reason ?? "terminal_vanished")
      : RECOVERED_SHELL_EXIT_REASON;
  agent.updatedAt = batchTime;
  return previous;
}

export function buildNewStoredAgent(options: {
  readonly envelope: AgentEnvelope;
  readonly status: AgentStatus;
  readonly terminalState: string | null;
  readonly observedAt: Date;
  readonly lastActivityAt: Date;
}): StoredAgent {
  const metadata: Record<string, unknown> = { ...options.envelope.metadata };
  return {
    id: crypto.randomUUID(),
    ...buildInitialAgentFields(options),
    firstMetadata: { ...metadata },
    metadata,
    createdAt: options.observedAt,
    updatedAt: options.observedAt,
  };
}

function applySessionFields(existing: StoredAgent, meta: AgentMetadata): void {
  existing.sessionId = meta.sessionId ?? existing.sessionId;
  existing.sessionFile = meta.sessionFile ?? existing.sessionFile;
  existing.sessionLink = meta.sessionLink ?? existing.sessionLink;
  existing.brimSessionId = meta.brimSessionId ?? existing.brimSessionId;
  existing.costProvenance = meta.costProvenance ?? existing.costProvenance;
}

function applyIdentityFields(existing: StoredAgent, meta: AgentMetadata): void {
  existing.initiator = meta.herdrInitiator ?? existing.initiator;
  existing.parentKey = meta.parentKey ?? existing.parentKey;
  existing.launchId = meta.launchId ?? existing.launchId;
  existing.hostname = meta.hostname ?? existing.hostname;
  existing.machineId = meta.machineId ?? existing.machineId;
  existing.platform = meta.platform ?? existing.platform;
  existing.harness = meta.harness ?? existing.harness;
  existing.harnessVersion = meta.harnessVersion ?? existing.harnessVersion;
  existing.executable = meta.executable ?? existing.executable;
  existing.model = meta.model ?? existing.model;
  existing.effort = meta.effort ?? existing.effort;
  applySessionFields(existing, meta);
}

function applyHerdrFields(existing: StoredAgent, meta: AgentMetadata): void {
  existing.herdrCoreId = meta.herdrCoreId ?? existing.herdrCoreId;
  existing.hcTerminal = meta.hcTerminal ?? existing.hcTerminal;
  existing.hcAddress = meta.hcAddress ?? existing.hcAddress;
  existing.herdrSpace = meta.herdrSpace ?? existing.herdrSpace;
  existing.herdrSpaceName = meta.herdrSpaceName ?? existing.herdrSpaceName;
  existing.herdrTab = meta.herdrTab ?? existing.herdrTab;
  existing.herdrTabName = meta.herdrTabName ?? existing.herdrTabName;
  existing.herdrPane = meta.herdrPane ?? existing.herdrPane;
}

export function applyAgentUpdate(
  existing: StoredAgent,
  options: {
    readonly envelope: AgentEnvelope;
    readonly status?: AgentStatus | undefined;
    readonly terminalState?: string | undefined;
    readonly observedAt: Date;
    readonly lastActivityAt: Date;
  },
): void {
  const { envelope, observedAt } = options;
  const nextStatus = options.status ?? existing.status;

  existing.kind = envelope.kind;
  existing.name = envelope.name;
  applyIdentityFields(existing, envelope.metadata);
  applyHerdrFields(existing, envelope.metadata);

  existing.status = nextStatus;
  existing.terminalState = options.terminalState ?? existing.terminalState;
  existing.lastHeartbeatAt = new Date(
    Math.max(observedAt.getTime(), existing.lastHeartbeatAt.getTime()),
  );
  existing.lastActivityAt = new Date(
    Math.max(
      options.lastActivityAt.getTime(),
      existing.lastActivityAt.getTime(),
    ),
  );
  if (nextStatus === "ended") {
    existing.endedAt ??= observedAt;
  } else if (isLiveAgentStatus(nextStatus)) {
    existing.endedAt = null;
    existing.exitReason = null;
  }
  existing.seenCount += 1;
  existing.metadata = mergeAgentMetadata(existing.metadata, envelope.metadata);
  existing.updatedAt = observedAt;
}

function resolveLinkFields(
  input: ExtendedAgentLinkInput,
  existing: AgentLink | undefined,
) {
  return {
    title: input.title ?? existing?.title ?? null,
    url: input.url ?? existing?.url ?? null,
    status: input.status ?? existing?.status ?? null,
    viaLinkId: input.viaLinkId ?? existing?.viaLinkId ?? null,
  };
}

export function buildLinkRecord(params: {
  readonly agentId: string;
  readonly input: ExtendedAgentLinkInput;
  readonly existing: AgentLink | undefined;
  readonly source: string | undefined;
  readonly observedAt: Date;
}): AgentLink {
  const { agentId, input, existing, observedAt } = params;
  const resolvedSource = input.source ?? params.source;
  const iso = observedAt.toISOString();
  return {
    id: existing?.id ?? crypto.randomUUID(),
    agentId,
    kind: input.kind,
    role: input.role ?? "related",
    refId: input.ref,
    ...resolveLinkFields(input, existing),
    metadata: {
      ...existing?.metadata,
      ...input.metadata,
      ...(resolvedSource === undefined ? {} : { source: resolvedSource }),
    },
    createdAt: existing?.createdAt ?? iso,
    updatedAt: iso,
  };
}

function resolveWorktreeGitFields(
  input: HeartbeatWorktree,
  existing: AgentWorktree | undefined,
) {
  return {
    repo: input.repo ?? existing?.repo ?? null,
    branch: input.branch ?? existing?.branch ?? null,
    headSha: input.headSha ?? existing?.headSha ?? null,
  };
}

function resolveWorktreeFlags(
  input: HeartbeatWorktree,
  existing: AgentWorktree | undefined,
) {
  return {
    dirty: input.dirty ?? existing?.dirty ?? false,
    createdByAgent: input.createdByAgent ?? existing?.createdByAgent ?? false,
    isHerdrPool:
      input.isHerdrPool ??
      existing?.isHerdrPool ??
      input.path.includes(".herdr/worktrees"),
  };
}

export function buildWorktreeRecord(params: {
  readonly agent: StoredAgent;
  readonly hostname: string;
  readonly input: HeartbeatWorktree & {
    readonly removed?: boolean | undefined;
  };
  readonly existing: AgentWorktree | undefined;
  readonly observedAt: Date;
}): AgentWorktree {
  const { agent, hostname, input, existing, observedAt } = params;
  const removed = input.removed === true;
  const iso = observedAt.toISOString();
  return {
    id: existing?.id ?? crypto.randomUUID(),
    agentId: agent.id,
    agentKey: agent.key,
    hostname,
    machineId:
      input.machineId ?? agent.machineId ?? existing?.machineId ?? null,
    path: input.path,
    ...resolveWorktreeGitFields(input, existing),
    ...resolveWorktreeFlags(input, existing),
    status: removed ? "removed" : "active",
    firstSeenAt: existing?.firstSeenAt ?? iso,
    lastSeenAt: iso,
    removedAt: removed ? iso : null,
  };
}

export function markInMemoryWorktreeRemoved(
  worktrees: Map<string, AgentWorktree>,
  input: AgentWorktreeRemovedInput,
  observedAt: Date,
): number {
  let removedCount = 0;
  const iso = observedAt.toISOString();
  for (const [key, wt] of worktrees.entries()) {
    const sameMachine =
      wt.machineId === input.machineId || wt.hostname === input.machineId;
    if (sameMachine && wt.status === "active" && wt.path === input.path) {
      worktrees.set(key, {
        ...wt,
        status: "removed",
        removedAt: iso,
        lastSeenAt: iso,
      });
      removedCount += 1;
    }
  }
  return removedCount;
}

export function filterInMemoryWorktrees(
  worktrees: Iterable<AgentWorktree>,
  agentId: string | undefined,
  input: ListWorktreesInput,
): AgentWorktree[] {
  const limit = input.limit ?? 100;
  return [...worktrees]
    .filter((wt) => {
      if (agentId !== undefined && wt.agentId !== agentId) return false;
      if (input.hostname !== undefined && wt.hostname !== input.hostname) {
        return false;
      }
      if (input.machineId !== undefined && wt.machineId !== input.machineId) {
        return false;
      }
      if (input.status !== undefined) return wt.status === input.status;
      return input.includeRemoved === true || wt.status !== "removed";
    })
    .toSorted((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
    .slice(0, limit);
}

export function filterInMemoryPlans(
  plans: Iterable<AgentPlan>,
  agentId: string | undefined,
  input: ListPlansInput,
): AgentPlan[] {
  const limit = input.limit ?? 100;
  return [...plans]
    .filter((plan) => {
      if (agentId !== undefined && plan.agentId !== agentId) return false;
      if (input.machineId !== undefined && plan.machineId !== input.machineId) {
        return false;
      }
      return (
        input.sha256 === undefined ||
        plan.sha256.toLowerCase() === input.sha256.toLowerCase()
      );
    })
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, limit);
}

export function upsertInMemoryLinks(
  store: Map<string, AgentLink>,
  params: {
    readonly agentId: string;
    readonly links: readonly ExtendedAgentLinkInput[];
    readonly source: string | undefined;
    readonly observedAt: Date;
  },
): AgentLink[] {
  return params.links.map((input) => {
    const key = `${params.agentId}\u0000${input.kind}\u0000${input.ref}\u0000${input.role ?? "related"}`;
    const record = buildLinkRecord({
      agentId: params.agentId,
      input,
      existing: store.get(key),
      source: params.source,
      observedAt: params.observedAt,
    });
    store.set(key, record);
    return record;
  });
}

export function upsertInMemoryWorktree(
  store: Map<string, AgentWorktree>,
  agent: StoredAgent,
  input: HeartbeatWorktree & { readonly removed?: boolean | undefined },
  observedAt: Date,
): AgentWorktree {
  const hostname =
    input.hostname ??
    agent.hostname ??
    input.machineId ??
    agent.machineId ??
    "unknown";
  const key = `${agent.id}\u0000${hostname}\u0000${input.path}`;
  const record = buildWorktreeRecord({
    agent,
    hostname,
    input,
    existing: store.get(key),
    observedAt,
  });
  store.set(key, record);
  return record;
}

export function buildPlanRecord(
  agent: StoredAgent,
  input: UpsertPlanRecordInput,
  existing: AgentPlan | undefined,
  now: Date,
): AgentPlan {
  const iso = now.toISOString();
  return {
    id: existing?.id ?? crypto.randomUUID(),
    agentId: agent.id,
    agentKey: agent.key,
    title: input.title,
    sourcePath: input.sourcePath,
    machineId: input.machineId ?? existing?.machineId ?? agent.machineId,
    artifactId: input.artifactId ?? existing?.artifactId ?? null,
    artifactUrl: input.artifactUrl ?? existing?.artifactUrl ?? null,
    s3Key: input.s3Key,
    sha256: input.sha256.toLowerCase(),
    bytes: input.bytes,
    createdAt: existing?.createdAt ?? iso,
    updatedAt: iso,
  };
}
