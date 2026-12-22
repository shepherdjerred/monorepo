import {
  AgentLinkKindSchema,
  HerdrPriorityLevelSchema,
  type AgentLinkCounts,
  type AgentLinkSummary,
  type HerdrPriorityLevel,
} from "#shared/contract.ts";
import type { PrismaClient } from "#generated/prisma/client.ts";
import {
  accumulateLinkKindCount,
  emptyAgentLinkCounts,
  selectTopAgentLinks,
} from "#infrastructure/repository.ts";

export type ListEnrichmentPageRow = {
  readonly id: string;
  readonly key: string;
  readonly herdrCoreId: string | null;
  readonly hcTerminal: string | null;
};

export type ListEnrichments = {
  readonly countsByKey: Record<string, AgentLinkCounts>;
  readonly prioritiesByKey: Record<string, HerdrPriorityLevel>;
  readonly topLinksByKey: Record<string, AgentLinkSummary[]>;
};

type PrismaLinkSelection = {
  readonly agentId: string;
  readonly kind: string;
  readonly role: string;
  readonly refId: string;
  readonly title: string | null;
  readonly url: string | null;
  readonly status: string | null;
  readonly updatedAt: Date;
};

type PrismaPrioritySelection = {
  readonly coreId: string;
  readonly terminalId: string;
  readonly agentId: string | null;
  readonly priority: string | null;
};

function populateLinkEnrichments(
  linkRows: readonly PrismaLinkSelection[],
  idToKey: ReadonlyMap<string, string>,
  countsByKey: Record<string, AgentLinkCounts>,
  topLinksByKey: Record<string, AgentLinkSummary[]>,
): void {
  const linksByAgentId = new Map<
    string,
    (AgentLinkSummary & { readonly updatedAt: string })[]
  >();
  for (const link of linkRows) {
    const key = idToKey.get(link.agentId);
    const counts = key === undefined ? undefined : countsByKey[key];
    if (counts !== undefined) accumulateLinkKindCount(counts, link.kind, 1);
    const parsedKind = AgentLinkKindSchema.safeParse(link.kind);
    if (!parsedKind.success) continue;
    const bucket = linksByAgentId.get(link.agentId) ?? [];
    bucket.push({
      kind: parsedKind.data,
      role: link.role,
      refId: link.refId,
      title: link.title,
      url: link.url,
      status: link.status,
      updatedAt: link.updatedAt.toISOString(),
    });
    linksByAgentId.set(link.agentId, bucket);
  }
  for (const [agentId, links] of linksByAgentId.entries()) {
    const key = idToKey.get(agentId);
    if (key !== undefined) topLinksByKey[key] = selectTopAgentLinks(links);
  }
}

function applyUnlinkedPriority(
  page: readonly ListEnrichmentPageRow[],
  row: PrismaPrioritySelection,
  level: HerdrPriorityLevel,
  prioritiesByKey: Record<string, HerdrPriorityLevel>,
): void {
  for (const agent of page) {
    if (
      agent.herdrCoreId === row.coreId &&
      agent.hcTerminal === row.terminalId &&
      prioritiesByKey[agent.key] === undefined
    ) {
      prioritiesByKey[agent.key] = level;
    }
  }
}

function applyLinkedPriority(
  agent: ListEnrichmentPageRow | undefined,
  row: PrismaPrioritySelection,
  level: HerdrPriorityLevel,
  prioritiesByKey: Record<string, HerdrPriorityLevel>,
): void {
  if (agent === undefined) return;
  const hasCurrentTerminal =
    agent.herdrCoreId !== null && agent.hcTerminal !== null;
  if (
    !hasCurrentTerminal ||
    (agent.herdrCoreId === row.coreId && agent.hcTerminal === row.terminalId)
  ) {
    prioritiesByKey[agent.key] = level;
  }
}

function populatePriorities(
  priorityRows: readonly PrismaPrioritySelection[],
  page: readonly ListEnrichmentPageRow[],
  prioritiesByKey: Record<string, HerdrPriorityLevel>,
): void {
  const agentById = new Map<string, ListEnrichmentPageRow>();
  for (const agent of page) agentById.set(agent.id, agent);
  for (const row of priorityRows) {
    const parsed = HerdrPriorityLevelSchema.safeParse(row.priority);
    if (!parsed.success) continue;
    if (row.agentId === null) {
      applyUnlinkedPriority(page, row, parsed.data, prioritiesByKey);
    } else {
      applyLinkedPriority(
        agentById.get(row.agentId),
        row,
        parsed.data,
        prioritiesByKey,
      );
    }
  }
}

export async function fetchPrismaListEnrichments(
  prisma: PrismaClient,
  page: readonly ListEnrichmentPageRow[],
): Promise<ListEnrichments> {
  const countsByKey: Record<string, AgentLinkCounts> = {};
  const prioritiesByKey: Record<string, HerdrPriorityLevel> = {};
  const topLinksByKey: Record<string, AgentLinkSummary[]> = {};
  if (page.length === 0) {
    return { countsByKey, prioritiesByKey, topLinksByKey };
  }

  const idToKey = new Map<string, string>();
  const terminalPairs: { coreId: string; terminalId: string }[] = [];
  for (const row of page) {
    idToKey.set(row.id, row.key);
    countsByKey[row.key] = emptyAgentLinkCounts();
    topLinksByKey[row.key] = [];
    if (row.herdrCoreId !== null && row.hcTerminal !== null) {
      terminalPairs.push({
        coreId: row.herdrCoreId,
        terminalId: row.hcTerminal,
      });
    }
  }
  const ids = [...idToKey.keys()];

  const [linkRows, planGroups, priorityRows] = await Promise.all([
    prisma.agentLink.findMany({
      where: { agentId: { in: ids } },
      select: {
        agentId: true,
        kind: true,
        role: true,
        refId: true,
        title: true,
        url: true,
        status: true,
        updatedAt: true,
      },
    }),
    prisma.agentPlan.groupBy({
      by: ["agentId"],
      where: { agentId: { in: ids } },
      _count: { _all: true },
    }),
    prisma.herdrPriority.findMany({
      where: {
        ended: false,
        priority: { not: null },
        OR: [
          { agentId: { in: ids } },
          ...(terminalPairs.length > 0
            ? [{ agentId: null, OR: terminalPairs }]
            : []),
        ],
      },
      select: {
        coreId: true,
        terminalId: true,
        agentId: true,
        priority: true,
      },
    }),
  ]);

  populateLinkEnrichments(linkRows, idToKey, countsByKey, topLinksByKey);
  for (const group of planGroups) {
    const key = idToKey.get(group.agentId);
    const entry = key === undefined ? undefined : countsByKey[key];
    if (entry !== undefined) entry.plans += group._count._all;
  }
  populatePriorities(priorityRows, page, prioritiesByKey);

  return { countsByKey, prioritiesByKey, topLinksByKey };
}
