import {
  AgentHarnessSchema,
  type AckWakeupInput,
  type AckWakeupOutput,
  type AgentEnvelope,
  type AgentKey,
  type AgentLink,
  type AgentLinkCounts,
  type AgentLinkSummary,
  type AgentOrphansInput,
  type AgentOrphansOutput,
  type AgentOwnership,
  type AgentPlan,
  type AgentProfile,
  type AgentRecord,
  type AgentStatus,
  type AgentWorktree,
  type AgentWorktreeRemovedInput,
  type AgentWorktreeReport,
  type ClaimPendingWakeupsInput,
  type ClaimPendingWakeupsOutput,
  type DiscoverHit,
  type EndAgentInput,
  type EnqueueWakeupInput,
  type EnqueueWakeupOutput,
  type HeartbeatBatchInput,
  type HeartbeatBatchOutput,
  type LinksByKindInput,
  type LinksByKindOutput,
  type LinksByRefInput,
  type LinksByRefOutput,
  type ListAgentsInput,
  type ListAgentsOutput,
  type ListPlansInput,
  type ListWakeupsInput,
  type ListWakeupsOutput,
  type ListWorktreesInput,
  type MarkWorktreeRemovedOutput,
  type PriorityDelete,
  type PriorityImport,
  type PriorityPut,
  type PriorityState,
  type RegisterAgentExpandedInput,
  type RegisterAgentOutput,
  type ResolveTargetOutput,
  type SweepStaleOutput,
  type UpsertAgentLinksExpandedInput,
  type UpsertAgentLinksOutput,
  type UpsertPlanInput,
  type WorkerVitalsRecord,
} from "#shared/contract.ts";
import { compareAgentLiveness } from "#domain/staleness.ts";

export class AgentNotFoundError extends Error {
  override readonly name = "AgentNotFoundError";
  readonly agentKey: string;

  constructor(agentKey: string) {
    super(`Agent not found: ${agentKey}`);
    this.agentKey = agentKey;
  }
}

export class PlanNotFoundError extends Error {
  override readonly name = "PlanNotFoundError";
}

export class WakeupNotFoundError extends Error {
  override readonly name = "WakeupNotFoundError";
  readonly wakeupId: string;

  constructor(wakeupId: string) {
    super(`Agent wakeup not found: ${wakeupId}`);
    this.wakeupId = wakeupId;
  }
}

export type UpsertPlanRecordInput = Omit<
  UpsertPlanInput,
  "content" | "s3Key" | "sha256" | "bytes"
> & {
  readonly s3Key: string;
  readonly sha256: string;
  readonly bytes: number;
};

export type PriorityMutationResult = {
  readonly applied: boolean;
  readonly state: PriorityState;
};

export type AgentsRepository = {
  // ── Agents ───────────────────────────────────────────────────────────────
  registerAgent: (
    input: RegisterAgentExpandedInput,
    now: Date,
  ) => Promise<RegisterAgentOutput>;
  heartbeatBatch: (
    input: HeartbeatBatchInput,
    now: Date,
  ) => Promise<HeartbeatBatchOutput>;
  endAgent: (input: EndAgentInput, now: Date) => Promise<AgentRecord>;
  findAgentByKey: (key: AgentKey) => Promise<AgentRecord | null>;
  getAgentProfile: (key: AgentKey) => Promise<AgentProfile | null>;
  getAgentOwnership: (key: AgentKey) => Promise<AgentOwnership | null>;
  listSubtreeAgents: (rootKey: AgentKey) => Promise<AgentRecord[]>;
  listOrphans: (input: AgentOrphansInput) => Promise<AgentOrphansOutput>;
  listAgentKeys: () => Promise<readonly AgentKey[]>;
  listAgents: (input: ListAgentsInput) => Promise<ListAgentsOutput>;
  resolveTarget: (target: string) => Promise<ResolveTargetOutput>;
  sweepStale: (
    staleAfterSeconds: number,
    now: Date,
  ) => Promise<SweepStaleOutput>;
  countByStatus: () => Promise<Readonly<Record<AgentStatus, number>>>;

  // ── Links ────────────────────────────────────────────────────────────────
  upsertLinks: (
    input: UpsertAgentLinksExpandedInput,
    now: Date,
  ) => Promise<UpsertAgentLinksOutput>;
  findLinksByRef: (input: LinksByRefInput) => Promise<LinksByRefOutput>;
  listLinksByKind: (input: LinksByKindInput) => Promise<LinksByKindOutput>;

  // ── Worktrees ────────────────────────────────────────────────────────────
  reportWorktree: (
    input: AgentWorktreeReport,
    now: Date,
  ) => Promise<AgentWorktree>;
  markWorktreeRemoved: (
    input: AgentWorktreeRemovedInput,
    now: Date,
  ) => Promise<MarkWorktreeRemovedOutput>;
  listWorktrees: (input: ListWorktreesInput) => Promise<AgentWorktree[]>;

  // ── Plans ────────────────────────────────────────────────────────────────
  upsertPlan: (input: UpsertPlanRecordInput, now: Date) => Promise<AgentPlan>;
  findPlanById: (id: string) => Promise<AgentPlan | null>;
  findPlanByAgentAndPath: (
    agentKey: AgentKey,
    sourcePath: string,
  ) => Promise<AgentPlan | null>;
  listPlans: (input: ListPlansInput) => Promise<AgentPlan[]>;

  // ── Unified Discovery Search (non-transcript entities) ───────────────────
  searchEntities: (options: {
    readonly query: string;
    readonly includeHistorical: boolean;
    readonly limit: number;
  }) => Promise<DiscoverHit[]>;

  // ── Shared Herdr Priorities ──────────────────────────────────────────────
  getHerdrPriority: (
    coreId: string,
    terminalId: string,
  ) => Promise<PriorityState>;
  listHerdrPriorities: () => Promise<PriorityState[]>;
  putHerdrPriority: (
    coreId: string,
    terminalId: string,
    input: PriorityPut,
    now: Date,
  ) => Promise<PriorityMutationResult>;
  deleteHerdrPriority: (
    coreId: string,
    terminalId: string,
    input: PriorityDelete,
    now: Date,
  ) => Promise<PriorityMutationResult>;
  importHerdrPriorities: (input: PriorityImport, now: Date) => Promise<number>;

  // ── Owner Wakeup Queue ───────────────────────────────────────────────────
  enqueueWakeup: (
    input: EnqueueWakeupInput,
    now: Date,
  ) => Promise<EnqueueWakeupOutput>;
  claimPendingWakeups: (
    input: ClaimPendingWakeupsInput,
    now: Date,
  ) => Promise<ClaimPendingWakeupsOutput>;
  ackWakeup: (input: AckWakeupInput, now: Date) => Promise<AckWakeupOutput>;
  listWakeups: (input: ListWakeupsInput) => Promise<ListWakeupsOutput>;
  // ── Worker Vitals ────────────────────────────────────────────────────────
  listWorkerVitals: () => Promise<WorkerVitalsRecord[]>;
  touchWorkerDispatchedAt: (
    machineId: string,
    dispatchedAt: Date,
  ) => Promise<void>;

  // ── Lifecycle ────────────────────────────────────────────────────────────
  ping: () => Promise<boolean>;
  close: () => Promise<void>;
};

export function emptyAgentLinkCounts(): AgentLinkCounts {
  return {
    issues: 0,
    incidents: 0,
    prs: 0,
    deliveries: 0,
    artifacts: 0,
    traces: 0,
    plans: 0,
  };
}

export function accumulateLinkKindCount(
  counts: AgentLinkCounts,
  kind: string,
  delta: number,
): void {
  switch (kind) {
    case "tracker_issue":
    case "forum_post": {
      counts.issues += delta;
      break;
    }
    case "incident":
    case "alert": {
      counts.incidents += delta;
      break;
    }
    case "pr": {
      counts.prs += delta;
      break;
    }
    case "delivery": {
      counts.deliveries += delta;
      break;
    }
    case "artifact": {
      counts.artifacts += delta;
      break;
    }
    case "trace": {
      counts.traces += delta;
      break;
    }
    default: {
      break;
    }
  }
}

const TOP_LINK_KIND_PRIORITY: Readonly<Record<string, number>> = {
  incident: 0,
  pr: 1,
  tracker_issue: 2,
  forum_post: 3,
  plan: 4,
  artifact: 5,
  delivery: 6,
  alert: 7,
  trace: 8,
};

export const MAX_TOP_LINKS_PER_AGENT = 6;

export function selectTopAgentLinks(
  links: readonly Pick<
    AgentLink,
    "kind" | "role" | "refId" | "title" | "url" | "status" | "updatedAt"
  >[],
): AgentLinkSummary[] {
  return [...links]
    .toSorted((left, right) => {
      const leftRank = TOP_LINK_KIND_PRIORITY[left.kind] ?? 99;
      const rightRank = TOP_LINK_KIND_PRIORITY[right.kind] ?? 99;
      if (leftRank !== rightRank) return leftRank - rightRank;
      const timeDiff = right.updatedAt.localeCompare(left.updatedAt);
      return timeDiff === 0 ? left.refId.localeCompare(right.refId) : timeDiff;
    })
    .slice(0, MAX_TOP_LINKS_PER_AGENT)
    .map(({ kind, role, refId, title, url, status }) => ({
      kind,
      role,
      refId,
      title,
      url,
      status,
    }));
}

/**
 * Builds a minimal archived agent envelope when a historical plan is synced
 * before its owning session was ever registered.
 */
export function buildPlanFallbackEnvelope(
  input: UpsertPlanRecordInput,
): AgentEnvelope {
  const colonIdx = input.agentKey.indexOf(":");
  const prefix =
    colonIdx === -1 ? input.agentKey : input.agentKey.slice(0, colonIdx);
  const suffix = colonIdx === -1 ? "" : input.agentKey.slice(colonIdx + 1);
  const parsedHarness = AgentHarnessSchema.safeParse(prefix);
  return {
    key: input.agentKey,
    kind: "agent",
    name: prefix.length > 0 ? prefix : input.agentKey,
    metadata: {
      ...(parsedHarness.success ? { harness: parsedHarness.data } : {}),
      ...(suffix.length > 0 ? { sessionId: suffix } : {}),
      ...(input.machineId === undefined ? {} : { machineId: input.machineId }),
      plan: input.sourcePath,
    },
  };
}

export function buildWorktreeFallbackEnvelope(
  input: Pick<AgentWorktreeReport, "agentKey" | "machineId">,
  agentKey: AgentKey,
  hostname: string,
): AgentEnvelope {
  return {
    key: agentKey,
    kind: input.agentKey === undefined ? "system" : "agent",
    name: input.agentKey === undefined ? hostname : agentKey,
    metadata: { hostname, machineId: input.machineId },
  };
}

export function groupLinksByKind(
  links: readonly AgentLink[],
): Record<string, AgentLink[]> {
  const grouped: Record<string, AgentLink[]> = {};
  for (const link of links) {
    const existing = grouped[link.kind];
    grouped[link.kind] = existing === undefined ? [link] : [...existing, link];
  }
  return grouped;
}

export function sortAgentsByLiveness(
  agents: readonly AgentRecord[],
): AgentRecord[] {
  return [...agents].toSorted(compareAgentLiveness);
}
