import type {
  AgentKey,
  AgentLink,
  AgentPlan,
  AgentProfile,
  AgentRecord,
  AgentStatus,
  AgentWorktree,
  AgentWorktreeRemovedInput,
  AgentWorktreeReport,
  BillingReading,
  BrimCollectorInfo,
  DiscoverHit,
  EndAgentInput,
  HeartbeatBatchInput,
  HeartbeatBatchOutput,
  LinksByRefInput,
  LinksByRefOutput,
  ListAgentsInput,
  ListAgentsOutput,
  ListPlansInput,
  ListWorktreesInput,
  MacBookPublication,
  MarkWorktreeRemovedOutput,
  PriorityDelete,
  PriorityImport,
  PriorityPut,
  PriorityState,
  QuotaHistorySample,
  QuotaReading,
  QuotaSnapshot,
  RegisterAgentExpandedInput,
  RegisterAgentOutput,
  ResolveTargetOutput,
  SweepStaleOutput,
  UpsertAgentLinksExpandedInput,
  UpsertAgentLinksOutput,
  UpsertPlanInput,
} from "#shared/contract.ts";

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

const STATUS_RANK: Readonly<Record<AgentStatus, number>> = {
  active: 0,
  idle: 1,
  blocked: 2,
  stale: 3,
  ended: 4,
};

export function sortAgentsByLiveness(
  agents: readonly AgentRecord[],
): AgentRecord[] {
  return [...agents].toSorted((left, right) => {
    const rankDiff = STATUS_RANK[left.status] - STATUS_RANK[right.status];
    return rankDiff === 0
      ? right.lastHeartbeatAt.localeCompare(left.lastHeartbeatAt)
      : rankDiff;
  });
}
