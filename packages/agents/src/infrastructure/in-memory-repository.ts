import {
  AgentEnvelopeSchema,
  type AgentEnvelope,
  type AgentKey,
  type AgentLink,
  type AgentPlan,
  type AgentProfile,
  type AgentRecord,
  type AgentSnapshot,
  type AgentStatus,
  type AgentWorktree,
  type AgentWorktreeRemovedInput,
  type AgentWorktreeReport,
  type DiscoverHit,
  type EndAgentInput,
  type ExtendedAgentLinkInput,
  type HeartbeatBatchInput,
  type HeartbeatBatchOutput,
  type HeartbeatWorktree,
  type LinksByRefInput,
  type ListAgentsInput,
  type ListPlansInput,
  type ListWorktreesInput,
  type MacBookPublication,
  type PriorityDelete,
  type PriorityImport,
  type PriorityPut,
  type RegisterAgentExpandedInput,
  type RegisterAgentOutput,
  type SweepStaleOutput,
  type UpsertAgentLinksExpandedInput,
  type UpsertAgentLinksOutput,
  type UpsertPlanInput,
} from "#shared/contract.ts";
import {
  detectMaterialChanges,
  extractMaterialState,
} from "#domain/snapshot.ts";
import { isAgentStale, isLiveAgentStatus } from "#domain/staleness.ts";
import { InMemoryBrimStore } from "#infrastructure/in-memory-brim.ts";
import {
  buildInMemoryAgentProfile,
  searchInMemoryEntities,
} from "#infrastructure/in-memory-discover.ts";
import {
  applyAgentUpdate,
  buildLinkRecord,
  buildNewStoredAgent,
  buildPlanRecord,
  buildWorktreeRecord,
  filterInMemoryPlans,
  filterInMemoryWorktrees,
  markInMemoryWorktreeRemoved,
  unchangedRegistration,
} from "#infrastructure/in-memory-mutations.ts";
import {
  findInMemoryLinksByRef,
  listInMemoryAgents,
  resolveInMemoryTarget,
  toAgentRecord,
  type StoredAgent,
} from "#infrastructure/in-memory-search.ts";
import {
  AgentNotFoundError,
  buildPlanFallbackEnvelope,
  type AgentsRepository,
} from "#infrastructure/repository.ts";

function parseTimestamp(iso: string | undefined, fallback: Date): Date {
  return iso === undefined ? fallback : new Date(iso);
}

export class InMemoryAgentsRepository implements AgentsRepository {
  readonly #agentsByKey = new Map<string, StoredAgent>();
  readonly #agentsById = new Map<string, StoredAgent>();
  readonly #worktrees = new Map<string, AgentWorktree>();
  readonly #links = new Map<string, AgentLink>();
  readonly #plans = new Map<string, AgentPlan>();
  readonly #snapshots: AgentSnapshot[] = [];
  readonly #brim = new InMemoryBrimStore();

  #snapshotState() {
    return {
      agentsByKey: this.#agentsByKey,
      agentsById: this.#agentsById,
      worktrees: this.#worktrees,
      links: this.#links,
      plans: this.#plans,
    };
  }

  #recordSnapshotIfChanged(
    agent: StoredAgent,
    previous: ReturnType<typeof extractMaterialState> | null,
    recordedAt: Date,
    extraPayload?: Readonly<Record<string, unknown>>,
  ): boolean {
    const diff = detectMaterialChanges(previous, extractMaterialState(agent));
    if (!diff.changed || diff.eventKind === null) return false;
    this.#snapshots.push({
      id: crypto.randomUUID(),
      agentId: agent.id,
      eventKind: diff.eventKind,
      payload: { changes: diff.changes, ...extraPayload },
      recordedAt: recordedAt.toISOString(),
    });
    return true;
  }
  #upsertAgentInternal(options: {
    readonly envelope: AgentEnvelope;
    readonly status?: AgentStatus | undefined;
    readonly terminalState?: string | undefined;
    readonly observedAt: Date;
    readonly lastActivityAt?: Date | undefined;
  }) {
    const existing = this.#agentsByKey.get(options.envelope.key);
    const lastActivityAt = options.lastActivityAt ?? options.observedAt;
    if (existing === undefined) {
      const stored = buildNewStoredAgent({
        envelope: options.envelope,
        status: options.status ?? "active",
        terminalState: options.terminalState ?? null,
        observedAt: options.observedAt,
        lastActivityAt,
      });
      this.#agentsByKey.set(stored.key, stored);
      this.#agentsById.set(stored.id, stored);
      return {
        stored,
        created: true,
        snapshotRecorded: this.#recordSnapshotIfChanged(
          stored,
          null,
          options.observedAt,
        ),
      };
    }
    const previous = extractMaterialState(existing);
    applyAgentUpdate(existing, { ...options, lastActivityAt });
    return {
      stored: existing,
      created: false,
      snapshotRecorded: this.#recordSnapshotIfChanged(
        existing,
        previous,
        options.observedAt,
      ),
    };
  }

  #upsertLinksForAgent(
    agent: StoredAgent,
    links: readonly ExtendedAgentLinkInput[],
    source: string | undefined,
    observedAt: Date,
  ): AgentLink[] {
    return links.map((input) => {
      const key = `${agent.id}\u0000${input.kind}\u0000${input.ref}\u0000${input.role ?? "related"}`;
      const record = buildLinkRecord({
        agentId: agent.id,
        input,
        existing: this.#links.get(key),
        source,
        observedAt,
      });
      this.#links.set(key, record);
      return record;
    });
  }

  #upsertWorktreeInternal(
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
      existing: this.#worktrees.get(key),
      observedAt,
    });
    this.#worktrees.set(key, record);
    return record;
  }

  #endVanishedTerminal(
    vanished: NonNullable<HeartbeatBatchInput["vanishedTerminals"]>[number],
    batchTime: Date,
  ): { readonly endedKeys: AgentKey[]; readonly snapshots: number } {
    const endedKeys: AgentKey[] = [];
    let snapshots = 0;
    for (const agent of this.#agentsByKey.values()) {
      if (
        agent.herdrCoreId !== vanished.herdrCoreId ||
        agent.hcTerminal !== vanished.hcTerminal ||
        !isLiveAgentStatus(agent.status)
      ) {
        continue;
      }
      const previous = extractMaterialState(agent);
      agent.status = "ended";
      agent.endedAt = batchTime;
      agent.exitReason = vanished.reason ?? "terminal_vanished";
      agent.updatedAt = batchTime;
      if (
        this.#recordSnapshotIfChanged(agent, previous, batchTime, {
          exitReason: agent.exitReason,
        })
      ) {
        snapshots += 1;
      }
      endedKeys.push(agent.key);
    }
    this.#brim.markTerminalEnded(
      vanished.herdrCoreId,
      vanished.hcTerminal,
      batchTime,
    );
    return { endedKeys, snapshots };
  }
  registerAgent(
    input: RegisterAgentExpandedInput,
    now: Date,
  ): Promise<RegisterAgentOutput> {
    const existing = this.#agentsByKey.get(input.agent.key);
    if (input.createOnly === true && existing !== undefined) {
      return Promise.resolve(unchangedRegistration(toAgentRecord(existing)));
    }
    const observedAt = parseTimestamp(input.observedAt, now);
    const { stored, created, snapshotRecorded } = this.#upsertAgentInternal({
      envelope: AgentEnvelopeSchema.parse(input.agent),
      status: input.status,
      observedAt,
    });
    const links =
      input.links === undefined || input.links.length === 0
        ? []
        : this.#upsertLinksForAgent(
            stored,
            input.links,
            input.source,
            observedAt,
          );
    return Promise.resolve({
      agent: toAgentRecord(stored),
      created,
      snapshotRecorded,
      linksUpserted: links.length,
    });
  }
  heartbeatBatch(
    input: HeartbeatBatchInput,
    now: Date,
  ): Promise<HeartbeatBatchOutput> {
    const batchTime = parseTimestamp(input.observedAt, now);
    let snapshotsRecorded = 0;
    for (const entry of input.entries) {
      const observedAt = parseTimestamp(entry.observedAt, batchTime);
      const result = this.#upsertAgentInternal({
        envelope: AgentEnvelopeSchema.parse(entry.agent),
        status: entry.status ?? "active",
        terminalState: entry.terminalState,
        observedAt,
        lastActivityAt: parseTimestamp(entry.lastActivityAt, observedAt),
      });
      if (result.snapshotRecorded) snapshotsRecorded += 1;
      if (entry.worktree !== undefined) {
        this.#upsertWorktreeInternal(result.stored, entry.worktree, observedAt);
      }
      if (entry.links !== undefined && entry.links.length > 0) {
        this.#upsertLinksForAgent(
          result.stored,
          entry.links,
          input.source,
          observedAt,
        );
      }
    }
    const endedKeys: AgentKey[] = [];
    for (const vanished of input.vanishedTerminals ?? []) {
      const res = this.#endVanishedTerminal(vanished, batchTime);
      endedKeys.push(...res.endedKeys);
      snapshotsRecorded += res.snapshots;
    }
    return Promise.resolve({
      processed: input.entries.length,
      endedKeys,
      snapshotsRecorded,
    });
  }

  endAgent(input: EndAgentInput, now: Date): Promise<AgentRecord> {
    const existing = this.#agentsByKey.get(input.agentKey);
    if (existing === undefined) {
      return Promise.reject(new AgentNotFoundError(input.agentKey));
    }
    const endedAt = parseTimestamp(input.endedAt, now);
    const previous = extractMaterialState(existing);
    existing.status = "ended";
    existing.endedAt = endedAt;
    existing.exitReason = input.exitReason ?? existing.exitReason ?? "ended";
    existing.updatedAt = endedAt;
    this.#recordSnapshotIfChanged(existing, previous, endedAt, {
      exitReason: existing.exitReason,
    });
    return Promise.resolve(toAgentRecord(existing));
  }

  findAgentByKey = (key: AgentKey): Promise<AgentRecord | null> => {
    const stored = this.#agentsByKey.get(key);
    return Promise.resolve(stored === undefined ? null : toAgentRecord(stored));
  };
  getAgentProfile = (key: AgentKey): Promise<AgentProfile | null> => {
    const stored = this.#agentsByKey.get(key);
    if (stored === undefined) return Promise.resolve(null);
    const priority =
      stored.herdrCoreId === null || stored.hcTerminal === null
        ? null
        : this.#brim.findPriority(stored.herdrCoreId, stored.hcTerminal);
    return Promise.resolve(
      buildInMemoryAgentProfile({
        stored,
        state: this.#snapshotState(),
        snapshots: this.#snapshots,
        priority,
      }),
    );
  };
  listAgents = (input: ListAgentsInput) =>
    Promise.resolve(listInMemoryAgents(this.#snapshotState(), input));
  resolveTarget = (target: string) =>
    Promise.resolve(resolveInMemoryTarget(this.#snapshotState(), target));
  findLinksByRef = (input: LinksByRefInput) =>
    Promise.resolve(findInMemoryLinksByRef(this.#snapshotState(), input));
  searchEntities = (options: {
    readonly query: string;
    readonly includeHistorical: boolean;
    readonly limit: number;
  }): Promise<DiscoverHit[]> =>
    Promise.resolve(searchInMemoryEntities(this.#snapshotState(), options));
  sweepStale = (
    staleAfterSeconds: number,
    now: Date,
  ): Promise<SweepStaleOutput> => {
    const sweptKeys: AgentKey[] = [];
    for (const agent of this.#agentsByKey.values()) {
      if (!isAgentStale(agent, now, staleAfterSeconds)) continue;
      const previous = extractMaterialState(agent);
      agent.status = "stale";
      agent.updatedAt = now;
      this.#recordSnapshotIfChanged(agent, previous, now, {
        staleAfterSeconds,
      });
      sweptKeys.push(agent.key);
    }
    return Promise.resolve({ sweptCount: sweptKeys.length, sweptKeys });
  };
  countByStatus = (): Promise<Readonly<Record<AgentStatus, number>>> => {
    const counts: Record<AgentStatus, number> = {
      active: 0,
      idle: 0,
      blocked: 0,
      ended: 0,
      stale: 0,
    };
    for (const agent of this.#agentsByKey.values()) counts[agent.status] += 1;
    return Promise.resolve(counts);
  };

  upsertLinks = (
    input: UpsertAgentLinksExpandedInput,
    now: Date,
  ): Promise<UpsertAgentLinksOutput> => {
    const agent = this.#agentsByKey.get(input.agentKey);
    return agent === undefined
      ? Promise.reject(new AgentNotFoundError(input.agentKey))
      : Promise.resolve({
          agentKey: agent.key,
          links: this.#upsertLinksForAgent(
            agent,
            input.links,
            input.source,
            parseTimestamp(input.observedAt, now),
          ),
        });
  };

  reportWorktree(
    input: AgentWorktreeReport,
    now: Date,
  ): Promise<AgentWorktree> {
    const observedAt = parseTimestamp(input.observedAt, now);
    const hostname = input.hostname ?? input.machineId;
    const agentKey = input.agentKey ?? `system:${input.machineId}`;
    const agent =
      this.#agentsByKey.get(agentKey) ??
      this.#upsertAgentInternal({
        envelope: {
          key: agentKey,
          kind: input.agentKey === undefined ? "system" : "agent",
          name: input.agentKey === undefined ? hostname : agentKey,
          metadata: { hostname, machineId: input.machineId },
        },
        status: "active",
        observedAt,
      }).stored;
    return Promise.resolve(
      this.#upsertWorktreeInternal(agent, { ...input, hostname }, observedAt),
    );
  }

  markWorktreeRemoved = (input: AgentWorktreeRemovedInput, now: Date) =>
    Promise.resolve({
      removedCount: markInMemoryWorktreeRemoved(
        this.#worktrees,
        input,
        parseTimestamp(input.observedAt, now),
      ),
    });

  #lookupAgentFilter(agentKey: AgentKey | undefined) {
    if (agentKey === undefined) return { missing: false, agentId: undefined };
    const agent = this.#agentsByKey.get(agentKey);
    return { missing: agent === undefined, agentId: agent?.id };
  }

  listWorktrees = (input: ListWorktreesInput) => {
    const { missing, agentId } = this.#lookupAgentFilter(input.agentKey);
    return Promise.resolve(
      missing
        ? []
        : filterInMemoryWorktrees(this.#worktrees.values(), agentId, input),
    );
  };

  upsertPlan = (input: UpsertPlanInput, now: Date) => {
    const envelope = AgentEnvelopeSchema.parse(
      buildPlanFallbackEnvelope(input),
    );
    const agent =
      this.#agentsByKey.get(input.agentKey) ??
      this.#upsertAgentInternal({ envelope, status: "ended", observedAt: now })
        .stored;
    const key = `${agent.id}\u0000${input.sourcePath}`;
    const plan = buildPlanRecord(agent, input, this.#plans.get(key), now);
    this.#plans.set(key, plan);
    return Promise.resolve(plan);
  };

  findPlanById = (id: string) =>
    Promise.resolve([...this.#plans.values()].find((p) => p.id === id) ?? null);
  findPlanByAgentAndPath = (agentKey: AgentKey, sourcePath: string) => {
    const agent = this.#agentsByKey.get(agentKey);
    const plan =
      agent === undefined
        ? null
        : this.#plans.get(`${agent.id}\u0000${sourcePath}`);
    return Promise.resolve(plan ?? null);
  };
  listPlans = (input: ListPlansInput) => {
    const { missing, agentId } = this.#lookupAgentFilter(input.agentKey);
    const plans = missing
      ? []
      : filterInMemoryPlans(this.#plans.values(), agentId, input);
    return Promise.resolve(plans);
  };
  getBrimCollector = () => Promise.resolve(this.#brim.collector());
  publishMacBook = (pub: MacBookPublication, now: Date) => {
    this.#brim.publish(pub, now);
    return Promise.resolve();
  };
  getBrimQuotas = (now: Date) => Promise.resolve(this.#brim.quotas(now));
  getBrimBilling = (now: Date) => Promise.resolve(this.#brim.billing(now));
  getBrimQuotaHistory = (now: Date) =>
    Promise.resolve(this.#brim.quotaHistory(now));
  getBrimRankingSnapshots = (now: Date) =>
    Promise.resolve(this.#brim.rankingSnapshots(now));
  getBrimFreshSnapshots = (now: Date) =>
    Promise.resolve(this.#brim.freshSnapshots(now));
  getHerdrPriority = (c: string, t: string) =>
    Promise.resolve(this.#brim.getPriority(c, t));
  listHerdrPriorities = () => Promise.resolve(this.#brim.listPriorities());
  putHerdrPriority = (c: string, t: string, input: PriorityPut, now: Date) =>
    Promise.resolve(this.#brim.putPriority(c, t, input, now));
  deleteHerdrPriority = (c: string, t: string, i: PriorityDelete, now: Date) =>
    Promise.resolve(this.#brim.deletePriority(c, t, i, now));
  importHerdrPriorities = (input: PriorityImport, now: Date) =>
    Promise.resolve(this.#brim.importPriorities(input, now));
  ping = () => Promise.resolve(true);
  close = () => Promise.resolve();
}
