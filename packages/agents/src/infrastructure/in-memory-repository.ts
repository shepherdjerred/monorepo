import {
  AgentEnvelopeSchema,
  type AgentEnvelope,
  type AgentKey,
  type AgentLink,
  type AgentOrphansInput,
  type AgentPlan,
  type AgentRecord,
  type AgentSnapshot,
  type AgentStatus,
  type AgentWorktree,
  type AgentWorktreeRemovedInput,
  type AgentWorktreeReport,
  type DiscoverHit,
  type EndAgentInput,
  type HeartbeatBatchInput,
  type HeartbeatBatchOutput,
  type LinksByKindInput,
  type LinksByRefInput,
  type ListAgentsInput,
  type ListPlansInput,
  type ListWorktreesInput,
  type PriorityDelete,
  type PriorityImport,
  type PriorityPut,
  type RegisterAgentExpandedInput,
  type RegisterAgentOutput,
  type SweepStaleOutput,
  type UpsertAgentLinksExpandedInput,
  type UpsertAgentLinksOutput,
} from "#shared/contract.ts";
import { extractMaterialState } from "#domain/snapshot.ts";
import { isAgentStale, predatesShellRecovery } from "#domain/staleness.ts";
import { InMemoryPrioritiesStore } from "#infrastructure/in-memory-priorities.ts";
import { InMemoryWakeupsStore } from "#infrastructure/wakeups/in-memory.ts";
import {
  orphansFromMemory,
  ownershipFromMemory,
  subtreeAgentsFromMemory,
} from "#infrastructure/in-memory-ownership.ts";
import {
  findInMemoryPlanByAgentAndPath,
  findInMemoryPlanById,
  inMemoryAgentProfile,
  recordInMemorySnapshotIfChanged,
  searchInMemoryEntities,
} from "#infrastructure/in-memory-discover.ts";
import {
  applyAgentUpdate,
  buildNewStoredAgent,
  buildPlanRecord,
  endAgentFromVanishedTerminal,
  filterInMemoryPlans,
  filterInMemoryWorktrees,
  findLatestAgentIdForTerminal,
  markInMemoryWorktreeRemoved,
  unchangedRegistration,
  upsertInMemoryLinks,
  upsertInMemoryWorktree,
} from "#infrastructure/in-memory-mutations.ts";
import { InMemoryWorkerVitalsStore } from "#infrastructure/vitals/in-memory.ts";
import {
  countStoredAgentsByStatus,
  findInMemoryLinksByRef,
  listInMemoryLinksByKind,
  listInMemoryAgents,
  toAgentRecord,
  type StoredAgent,
} from "#infrastructure/in-memory-search.ts";
import { resolveInMemoryTarget } from "#infrastructure/in-memory-target.ts";
import {
  AgentNotFoundError,
  buildPlanFallbackEnvelope,
  buildWorktreeFallbackEnvelope,
  type AgentsRepository,
  type UpsertPlanRecordInput,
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
  readonly #workerVitals = new InMemoryWorkerVitalsStore();
  readonly #snapshots: AgentSnapshot[] = [];
  readonly #priorities = new InMemoryPrioritiesStore(
    (coreId, terminalId) =>
      findLatestAgentIdForTerminal(
        this.#agentsByKey.values(),
        coreId,
        terminalId,
      ),
    (agentId) => this.#agentsById.get(agentId)?.lastHeartbeatAt ?? null,
  );
  readonly #wakeups = new InMemoryWakeupsStore((k) => this.#agentsByKey.get(k));

  #snapshotState() {
    return {
      agentsByKey: this.#agentsByKey,
      agentsById: this.#agentsById,
      worktrees: this.#worktrees,
      links: this.#links,
      plans: this.#plans,
      activePriorityForAgent: (
        id: string,
        c: string | null,
        t: string | null,
      ) => this.#priorities.activePriorityForAgent(id, c, t),
    };
  }

  #backlinkPriority(agent: StoredAgent): void {
    if (agent.herdrCoreId !== null && agent.hcTerminal !== null) {
      this.#priorities.backlinkAgent(
        agent.herdrCoreId,
        agent.hcTerminal,
        agent.id,
        agent.lastHeartbeatAt,
      );
    }
  }

  readonly #recordSnapshotIfChanged = (
    agent: StoredAgent,
    prev: ReturnType<typeof extractMaterialState> | null,
    recordedAt: Date,
    extraPayload?: Readonly<Record<string, unknown>>,
  ) =>
    recordInMemorySnapshotIfChanged(this.#snapshots, agent, prev, {
      recordedAt,
      extraPayload,
    });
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
      this.#backlinkPriority(stored);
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
    if (predatesShellRecovery(existing, options.observedAt)) {
      return { stored: existing, created: false, snapshotRecorded: false };
    }
    const previous = extractMaterialState(existing);
    applyAgentUpdate(existing, { ...options, lastActivityAt });
    this.#backlinkPriority(existing);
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

  #endVanishedTerminal(
    vanished: NonNullable<HeartbeatBatchInput["vanishedTerminals"]>[number],
    batchTime: Date,
  ): { readonly endedKeys: AgentKey[]; readonly snapshots: number } {
    const endedKeys: AgentKey[] = [];
    let snapshots = 0;
    for (const agent of this.#agentsByKey.values()) {
      const previous = endAgentFromVanishedTerminal(agent, vanished, batchTime);
      if (previous === null) continue;
      if (
        this.#recordSnapshotIfChanged(agent, previous, batchTime, {
          exitReason: agent.exitReason,
        })
      ) {
        snapshots += 1;
      }
      endedKeys.push(agent.key);
    }
    if (vanished.recoveredAgentKey === undefined) {
      this.#priorities.markTerminalEnded(
        vanished.herdrCoreId,
        vanished.hcTerminal,
        batchTime,
      );
    }
    return { endedKeys, snapshots };
  }
  registerAgent(
    input: RegisterAgentExpandedInput,
    now: Date,
  ): Promise<RegisterAgentOutput> {
    const existing = this.#agentsByKey.get(input.agent.key);
    if (existing !== undefined && input.createOnly === true) {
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
        : upsertInMemoryLinks(this.#links, {
            agentId: stored.id,
            links: input.links,
            source: input.source,
            observedAt,
          });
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
        upsertInMemoryWorktree(
          this.#worktrees,
          result.stored,
          entry.worktree,
          observedAt,
        );
      }
      if (entry.links !== undefined && entry.links.length > 0) {
        upsertInMemoryLinks(this.#links, {
          agentId: result.stored.id,
          links: entry.links,
          source: input.source,
          observedAt,
        });
      }
    }
    const endedKeys: AgentKey[] = [];
    for (const vanished of input.vanishedTerminals ?? []) {
      const res = this.#endVanishedTerminal(vanished, batchTime);
      endedKeys.push(...res.endedKeys);
      snapshotsRecorded += res.snapshots;
    }
    this.#workerVitals.recordIfPresent(input.hostVitals, batchTime);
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
  getAgentProfile = (key: AgentKey) =>
    Promise.resolve(
      inMemoryAgentProfile({
        stored: this.#agentsByKey.get(key),
        state: this.#snapshotState(),
        snapshots: this.#snapshots,
        priorityFor: (coreId, terminal) =>
          this.#priorities.findPriority(coreId, terminal),
      }),
    );

  getAgentOwnership = (k: AgentKey) =>
    Promise.resolve(ownershipFromMemory(this.#snapshotState(), k));
  listSubtreeAgents = (k: AgentKey) =>
    Promise.resolve(subtreeAgentsFromMemory(this.#snapshotState(), k));
  listOrphans = (i: AgentOrphansInput) =>
    Promise.resolve(orphansFromMemory(this.#snapshotState(), i));
  listAgentKeys = () =>
    Promise.resolve([...this.#agentsByKey.values()].map((a) => a.key));
  listAgents = (i: ListAgentsInput) =>
    Promise.resolve(listInMemoryAgents(this.#snapshotState(), i));
  resolveTarget = (t: string) =>
    Promise.resolve(resolveInMemoryTarget(this.#snapshotState(), t));
  findLinksByRef = (i: LinksByRefInput) =>
    Promise.resolve(findInMemoryLinksByRef(this.#snapshotState(), i));
  listLinksByKind = (i: LinksByKindInput) =>
    Promise.resolve(listInMemoryLinksByKind(this.#snapshotState(), i));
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
  countByStatus = () =>
    Promise.resolve(countStoredAgentsByStatus(this.#agentsByKey.values()));
  upsertLinks = (
    input: UpsertAgentLinksExpandedInput,
    now: Date,
  ): Promise<UpsertAgentLinksOutput> => {
    const agent = this.#agentsByKey.get(input.agentKey);
    return agent === undefined
      ? Promise.reject(new AgentNotFoundError(input.agentKey))
      : Promise.resolve({
          agentKey: agent.key,
          links: upsertInMemoryLinks(this.#links, {
            agentId: agent.id,
            links: input.links,
            source: input.source,
            observedAt: parseTimestamp(input.observedAt, now),
          }),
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
        envelope: buildWorktreeFallbackEnvelope(input, agentKey, hostname),
        status: "active",
        observedAt,
      }).stored;
    return Promise.resolve(
      upsertInMemoryWorktree(
        this.#worktrees,
        agent,
        { ...input, hostname },
        observedAt,
      ),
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

  #forAgent<T>(key: AgentKey | undefined, read: (id?: string) => T[]) {
    const agent = key === undefined ? undefined : this.#agentsByKey.get(key);
    return Promise.resolve(
      key !== undefined && agent === undefined ? [] : read(agent?.id),
    );
  }
  listWorktrees = (input: ListWorktreesInput) =>
    this.#forAgent(input.agentKey, (id) =>
      filterInMemoryWorktrees(this.#worktrees.values(), id, input),
    );
  upsertPlan = (input: UpsertPlanRecordInput, now: Date) => {
    const env = AgentEnvelopeSchema.parse(buildPlanFallbackEnvelope(input));
    const agent =
      this.#agentsByKey.get(input.agentKey) ??
      this.#upsertAgentInternal({
        envelope: env,
        status: "ended",
        observedAt: now,
      }).stored;
    const key = `${agent.id}\u0000${input.sourcePath}`;
    const plan = buildPlanRecord(agent, input, this.#plans.get(key), now);
    this.#plans.set(key, plan);
    return Promise.resolve(plan);
  };
  findPlanById = (id: string) =>
    Promise.resolve(findInMemoryPlanById(this.#plans, id));
  findPlanByAgentAndPath = (agentKey: AgentKey, sourcePath: string) =>
    Promise.resolve(
      findInMemoryPlanByAgentAndPath(
        this.#snapshotState(),
        agentKey,
        sourcePath,
      ),
    );
  listPlans = (input: ListPlansInput) =>
    this.#forAgent(input.agentKey, (id) =>
      filterInMemoryPlans(this.#plans.values(), id, input),
    );
  getHerdrPriority = (c: string, t: string) =>
    Promise.resolve(this.#priorities.getPriority(c, t));
  getHerdrPriorityAgentId = (c: string, t: string) =>
    this.#priorities.getLinkedAgentId(c, t);
  listHerdrPriorities = () =>
    Promise.resolve(this.#priorities.listPriorities());
  putHerdrPriority = (c: string, t: string, input: PriorityPut, now: Date) =>
    Promise.resolve(this.#priorities.putPriority(c, t, input, now));
  deleteHerdrPriority = (c: string, t: string, i: PriorityDelete, now: Date) =>
    Promise.resolve(this.#priorities.deletePriority(c, t, i, now));
  importHerdrPriorities = (input: PriorityImport, now: Date) =>
    Promise.resolve(this.#priorities.importPriorities(input, now));
  enqueueWakeup = this.#wakeups.enqueue;
  claimPendingWakeups = this.#wakeups.claimPending;
  ackWakeup = this.#wakeups.ack;
  listWakeups = this.#wakeups.list;
  listWorkerVitals = () => Promise.resolve(this.#workerVitals.list());
  touchWorkerDispatchedAt = (id: string, at: Date) =>
    this.#workerVitals.touchDispatchedAt(id, at);
  ping = () => Promise.resolve(true);
  close = () => Promise.resolve();
}
