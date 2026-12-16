import {
  AgentHarnessSchema,
  type AgentEnvelope,
  type AgentKey,
  type AgentLink,
  type AgentLinkCounts,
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
  type BillingReading,
  type BrimCollectorInfo,
  type DiscoverHit,
  type EndAgentInput,
  type HeartbeatBatchInput,
  type HeartbeatBatchOutput,
  type LinksByRefInput,
  type LinksByRefOutput,
  type ListAgentsInput,
  type ListAgentsOutput,
  type ListPlansInput,
  type ListWorktreesInput,
  type MacBookPublication,
  type MarkWorktreeRemovedOutput,
  type PriorityDelete,
  type PriorityImport,
  type PriorityPut,
  type PriorityState,
  type QuotaHistorySample,
  type QuotaReading,
  type QuotaSnapshot,
  type RegisterAgentExpandedInput,
  type RegisterAgentOutput,
  type ResolveTargetOutput,
  type SweepStaleOutput,
  type UpsertAgentLinksExpandedInput,
  type UpsertAgentLinksOutput,
  type UpsertPlanInput,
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
  upsertPlan: (input: UpsertPlanInput, now: Date) => Promise<AgentPlan>;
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

  // ── Folded Brim Storage (Collector, Quotas, Billing, Priorities) ─────────
  getBrimCollector: () => Promise<BrimCollectorInfo>;
  publishMacBook: (publication: MacBookPublication, now: Date) => Promise<void>;
  getBrimQuotas: (now: Date) => Promise<QuotaReading[]>;
  getBrimBilling: (now: Date) => Promise<BillingReading[]>;
  getBrimQuotaHistory: (now: Date) => Promise<QuotaHistorySample[]>;
  getBrimRankingSnapshots: (now: Date) => Promise<QuotaSnapshot[]>;
  getBrimFreshSnapshots: (now: Date) => Promise<QuotaSnapshot[]>;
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

/**
 * Builds a minimal archived agent envelope when a historical plan is synced
 * before its owning session was ever registered.
 */
export function buildPlanFallbackEnvelope(
  input: UpsertPlanInput,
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
