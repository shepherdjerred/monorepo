import { retryAgentWriteConflict } from "#infrastructure/prisma-transaction.ts";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  AgentEnvelopeSchema,
  AgentStatusSchema,
  type AgentKey,
  type AgentPlan,
  type AgentProfile,
  type AgentRecord,
  type AgentStatus,
  type AgentWorktree,
  type AgentWorktreeRemovedInput,
  type AgentWorktreeReport,
  type EndAgentInput,
  type HeartbeatBatchInput,
  type HeartbeatBatchOutput,
  type ListPlansInput,
  type ListWorktreesInput,
  type MarkWorktreeRemovedOutput,
  type RegisterAgentExpandedInput,
  type RegisterAgentOutput,
  type SweepStaleOutput,
  type UpsertAgentLinksExpandedInput,
  type UpsertAgentLinksOutput,
  type UpsertPlanInput,
} from "#shared/contract.ts";
import { toPriorityState } from "#domain/priorities.ts";
import { LIVE_AGENT_STATUSES, staleCutoffDate } from "#domain/staleness.ts";
import { PrismaClient } from "#generated/prisma/client.ts";
import {
  createAgentIfAbsentInTx,
  markVanishedTerminalsInTx,
  recordSnapshotIfChangedInTx,
  upsertAgentInTx,
  upsertLinksInTx,
  upsertWorktreeInTx,
} from "#infrastructure/prisma-agents.ts";
import { createPrismaPriorityOperations } from "#infrastructure/prisma-priorities.ts";
import {
  getPrismaAgentOwnership,
  listPrismaAgentKeys,
  listPrismaOrphans,
} from "#infrastructure/prisma-ownership.ts";
import {
  TRANSACTION_OPTIONS,
  materialFromRow,
  parseTimestamp,
  toAgentRecord,
  toLink,
  toPlan,
  toSnapshot,
  toStoredPriority,
  toWorktree,
} from "#infrastructure/prisma-mapping.ts";
import {
  findPrismaLinksByRef,
  listPrismaAgents,
  resolvePrismaTarget,
  searchPrismaEntities,
} from "#infrastructure/prisma-queries.ts";
import {
  AgentNotFoundError,
  buildPlanFallbackEnvelope,
  groupLinksByKind,
  sortAgentsByLiveness,
  type AgentsRepository,
} from "#infrastructure/repository.ts";

export function createAgentsDatabase(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

export function createPrismaAgentsRepository(
  prisma: PrismaClient,
): AgentsRepository {
  const priorities = createPrismaPriorityOperations(prisma);

  return {
    ...priorities,

    async registerAgent(
      input: RegisterAgentExpandedInput,
      now: Date,
    ): Promise<RegisterAgentOutput> {
      const observedAt = parseTimestamp(input.observedAt, now);
      const envelope = AgentEnvelopeSchema.parse(input.agent);
      return prisma.$transaction(async (tx) => {
        const register =
          input.createOnly === true ? createAgentIfAbsentInTx : upsertAgentInTx;
        const { row, created, snapshotRecorded } = await register(tx, {
          envelope,
          status: input.status,
          observedAt,
        });
        const links =
          (!created && input.createOnly === true) ||
          input.links === undefined ||
          input.links.length === 0
            ? []
            : await upsertLinksInTx(tx, row.id, input.links, input.source);
        return {
          agent: toAgentRecord(row),
          created,
          snapshotRecorded,
          linksUpserted: links.length,
        };
      }, TRANSACTION_OPTIONS);
    },

    async heartbeatBatch(
      input: HeartbeatBatchInput,
      now: Date,
    ): Promise<HeartbeatBatchOutput> {
      const batchTime = parseTimestamp(input.observedAt, now);
      return retryAgentWriteConflict(prisma, async (tx) => {
        let snapshotsRecorded = 0;
        for (const entry of input.entries) {
          const observedAt = parseTimestamp(entry.observedAt, batchTime);
          const result = await upsertAgentInTx(tx, {
            envelope: AgentEnvelopeSchema.parse(entry.agent),
            status: entry.status ?? "active",
            terminalState: entry.terminalState,
            observedAt,
            lastActivityAt: parseTimestamp(entry.lastActivityAt, observedAt),
          });
          if (result.snapshotRecorded) snapshotsRecorded += 1;
          if (entry.worktree !== undefined) {
            await upsertWorktreeInTx(
              tx,
              result.row,
              entry.worktree,
              observedAt,
            );
          }
          if (entry.links !== undefined && entry.links.length > 0) {
            await upsertLinksInTx(tx, result.row.id, entry.links, input.source);
          }
        }
        const vanished = await markVanishedTerminalsInTx(
          tx,
          input.vanishedTerminals ?? [],
          batchTime,
        );
        return {
          processed: input.entries.length,
          endedKeys: vanished.endedKeys,
          snapshotsRecorded: snapshotsRecorded + vanished.snapshots,
        };
      });
    },

    async endAgent(input: EndAgentInput, now: Date): Promise<AgentRecord> {
      const endedAt = parseTimestamp(input.endedAt, now);
      return prisma.$transaction(async (tx) => {
        const existing = await tx.agent.findUnique({
          where: { key: input.agentKey },
        });
        if (existing === null) throw new AgentNotFoundError(input.agentKey);
        const previous = materialFromRow(existing);
        const exitReason = input.exitReason ?? existing.exitReason ?? "ended";
        const updated = await tx.agent.update({
          where: { id: existing.id },
          data: { status: "ended", endedAt, exitReason },
        });
        await recordSnapshotIfChangedInTx(tx, {
          previous,
          row: updated,
          recordedAt: endedAt,
          extra: { exitReason },
        });
        return toAgentRecord(updated);
      }, TRANSACTION_OPTIONS);
    },

    async findAgentByKey(key: AgentKey): Promise<AgentRecord | null> {
      const row = await prisma.agent.findUnique({ where: { key } });
      return row === null ? null : toAgentRecord(row);
    },

    async getAgentProfile(key: AgentKey): Promise<AgentProfile | null> {
      const row = await prisma.agent.findUnique({
        where: { key },
        include: {
          worktrees: { orderBy: { lastSeenAt: "desc" } },
          links: { orderBy: { updatedAt: "desc" } },
          plans: { orderBy: { updatedAt: "desc" } },
          snapshots: { orderBy: { recordedAt: "desc" }, take: 200 },
        },
      });
      if (row === null) return null;

      const [childRows, priorityRow] = await Promise.all([
        prisma.agent.findMany({ where: { parentKey: row.key } }),
        row.herdrCoreId === null || row.hcTerminal === null
          ? Promise.resolve(null)
          : prisma.herdrPriority.findUnique({
              where: {
                coreId_terminalId: {
                  coreId: row.herdrCoreId,
                  terminalId: row.hcTerminal,
                },
              },
            }),
      ]);
      const links = row.links.map((link) => toLink(link));
      return {
        agent: toAgentRecord(row),
        worktrees: row.worktrees.map((wt) => toWorktree(wt, row.key)),
        links,
        linksByKind: groupLinksByKind(links),
        plans: row.plans.map((plan) => toPlan(plan, row.key)),
        children: sortAgentsByLiveness(childRows.map((c) => toAgentRecord(c))),
        snapshots: row.snapshots.map((snap) => toSnapshot(snap)),
        priority:
          priorityRow === null
            ? null
            : toPriorityState(toStoredPriority(priorityRow)),
      };
    },

    getAgentOwnership: (key) => getPrismaAgentOwnership(prisma, key),
    listOrphans: (input) => listPrismaOrphans(prisma, input),
    listAgentKeys: () => listPrismaAgentKeys(prisma),

    listAgents: (input) => listPrismaAgents(prisma, input),
    resolveTarget: (target) => resolvePrismaTarget(prisma, target),

    async sweepStale(
      staleAfterSeconds: number,
      now: Date,
    ): Promise<SweepStaleOutput> {
      const cutoff = staleCutoffDate(now, staleAfterSeconds);
      return prisma.$transaction(async (tx) => {
        const candidates = await tx.agent.findMany({
          where: {
            status: { in: [...LIVE_AGENT_STATUSES] },
            lastHeartbeatAt: { lte: cutoff },
          },
        });
        const sweptKeys: AgentKey[] = [];
        for (const agent of candidates) {
          const previous = materialFromRow(agent);
          const updated = await tx.agent.update({
            where: { id: agent.id },
            data: { status: "stale" },
          });
          await recordSnapshotIfChangedInTx(tx, {
            previous,
            row: updated,
            recordedAt: now,
            extra: { staleAfterSeconds },
          });
          sweptKeys.push(updated.key);
        }
        return { sweptCount: sweptKeys.length, sweptKeys };
      }, TRANSACTION_OPTIONS);
    },

    async countByStatus(): Promise<Readonly<Record<AgentStatus, number>>> {
      const counts: Record<AgentStatus, number> = {
        active: 0,
        idle: 0,
        blocked: 0,
        ended: 0,
        stale: 0,
      };
      const grouped = await prisma.agent.groupBy({
        by: ["status"],
        _count: { _all: true },
      });
      for (const entry of grouped) {
        const parsed = AgentStatusSchema.safeParse(entry.status);
        if (parsed.success) counts[parsed.data] = entry._count._all;
      }
      return counts;
    },

    async upsertLinks(
      input: UpsertAgentLinksExpandedInput,
      _now: Date,
    ): Promise<UpsertAgentLinksOutput> {
      return retryAgentWriteConflict(prisma, async (tx) => {
        const agent = await tx.agent.findUnique({
          where: { key: input.agentKey },
          select: { id: true, key: true },
        });
        if (agent === null) throw new AgentNotFoundError(input.agentKey);
        const links = await upsertLinksInTx(
          tx,
          agent.id,
          input.links,
          input.source,
        );
        return { agentKey: agent.key, links };
      });
    },

    findLinksByRef: (input) => findPrismaLinksByRef(prisma, input),

    async reportWorktree(
      input: AgentWorktreeReport,
      now: Date,
    ): Promise<AgentWorktree> {
      const observedAt = parseTimestamp(input.observedAt, now);
      const hostname = input.hostname ?? input.machineId;
      const agentKey = input.agentKey ?? `system:${input.machineId}`;
      return prisma.$transaction(async (tx) => {
        let agent = await tx.agent.findUnique({ where: { key: agentKey } });
        if (agent === null) {
          const created = await upsertAgentInTx(tx, {
            envelope: {
              key: agentKey,
              kind: input.agentKey === undefined ? "system" : "agent",
              name: input.agentKey === undefined ? hostname : agentKey,
              metadata: { hostname, machineId: input.machineId },
            },
            status: "active",
            observedAt,
          });
          agent = created.row;
        }
        return upsertWorktreeInTx(
          tx,
          agent,
          {
            hostname,
            machineId: input.machineId,
            path: input.path,
            repo: input.repo,
            branch: input.branch,
            headSha: input.headSha,
            dirty: input.dirty,
            createdByAgent: input.createdByAgent,
            removed: input.removed,
          },
          observedAt,
        );
      }, TRANSACTION_OPTIONS);
    },

    async markWorktreeRemoved(
      input: AgentWorktreeRemovedInput,
      now: Date,
    ): Promise<MarkWorktreeRemovedOutput> {
      const observedAt = parseTimestamp(input.observedAt, now);
      const result = await prisma.agentWorktree.updateMany({
        where: {
          status: "active",
          path: input.path,
          OR: [{ machineId: input.machineId }, { hostname: input.machineId }],
        },
        data: {
          status: "removed",
          removedAt: observedAt,
          lastSeenAt: observedAt,
        },
      });
      return { removedCount: result.count };
    },

    async listWorktrees(input: ListWorktreesInput): Promise<AgentWorktree[]> {
      const statusClause =
        input.status === undefined
          ? input.includeRemoved === true
            ? {}
            : { status: "active" }
          : { status: input.status };
      const rows = await prisma.agentWorktree.findMany({
        where: {
          ...(input.agentKey === undefined
            ? {}
            : { agent: { key: input.agentKey } }),
          ...(input.hostname === undefined ? {} : { hostname: input.hostname }),
          ...(input.machineId === undefined
            ? {}
            : { machineId: input.machineId }),
          ...statusClause,
        },
        include: { agent: { select: { key: true } } },
        orderBy: { lastSeenAt: "desc" },
        take: input.limit ?? 100,
      });
      return rows.map((row) => toWorktree(row, row.agent.key));
    },

    async upsertPlan(input: UpsertPlanInput, now: Date): Promise<AgentPlan> {
      return prisma.$transaction(async (tx) => {
        let agent = await tx.agent.findUnique({
          where: { key: input.agentKey },
          select: { id: true, key: true, machineId: true },
        });
        if (agent === null) {
          const created = await upsertAgentInTx(tx, {
            envelope: AgentEnvelopeSchema.parse(
              buildPlanFallbackEnvelope(input),
            ),
            status: "ended",
            observedAt: now,
          });
          agent = {
            id: created.row.id,
            key: created.row.key,
            machineId: created.row.machineId,
          };
        }
        const where = {
          agentId_sourcePath: {
            agentId: agent.id,
            sourcePath: input.sourcePath,
          },
        };
        const existing = await tx.agentPlan.findUnique({ where });
        const row = await tx.agentPlan.upsert({
          where,
          create: {
            agentId: agent.id,
            title: input.title,
            sourcePath: input.sourcePath,
            machineId: input.machineId ?? agent.machineId ?? null,
            artifactId: input.artifactId ?? null,
            artifactUrl: input.artifactUrl ?? null,
            s3Key: input.s3Key,
            sha256: input.sha256.toLowerCase(),
            bytes: input.bytes,
          },
          update: {
            title: input.title,
            machineId:
              input.machineId ?? existing?.machineId ?? agent.machineId ?? null,
            artifactId: input.artifactId ?? existing?.artifactId ?? null,
            artifactUrl: input.artifactUrl ?? existing?.artifactUrl ?? null,
            s3Key: input.s3Key,
            sha256: input.sha256.toLowerCase(),
            bytes: input.bytes,
          },
        });
        return toPlan(row, agent.key);
      }, TRANSACTION_OPTIONS);
    },

    async findPlanById(id: string): Promise<AgentPlan | null> {
      const row = await prisma.agentPlan.findUnique({
        where: { id },
        include: { agent: { select: { key: true } } },
      });
      return row === null ? null : toPlan(row, row.agent.key);
    },

    async findPlanByAgentAndPath(
      agentKey: AgentKey,
      sourcePath: string,
    ): Promise<AgentPlan | null> {
      const row = await prisma.agentPlan.findFirst({
        where: { agent: { key: agentKey }, sourcePath },
        include: { agent: { select: { key: true } } },
      });
      return row === null ? null : toPlan(row, row.agent.key);
    },

    async listPlans(input: ListPlansInput): Promise<AgentPlan[]> {
      const rows = await prisma.agentPlan.findMany({
        where: {
          ...(input.agentKey === undefined
            ? {}
            : { agent: { key: input.agentKey } }),
          ...(input.machineId === undefined
            ? {}
            : { machineId: input.machineId }),
          ...(input.sha256 === undefined
            ? {}
            : { sha256: input.sha256.toLowerCase() }),
        },
        include: { agent: { select: { key: true } } },
        orderBy: { updatedAt: "desc" },
        take: input.limit ?? 100,
      });
      return rows.map((row) => toPlan(row, row.agent.key));
    },

    searchEntities: (options) => searchPrismaEntities(prisma, options),

    async ping(): Promise<boolean> {
      await prisma.$queryRaw`SELECT 1`;
      return true;
    },

    async close(): Promise<void> {
      await prisma.$disconnect();
    },
  };
}
