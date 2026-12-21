import {
  AgentKeySchema,
  OWNERSHIP_LINK_KINDS,
  type AgentKey,
  type AgentOrphansInput,
  type AgentOrphansOutput,
  type AgentOwnership,
  type AgentRecord,
} from "#shared/contract.ts";
import {
  buildAgentOwnership,
  graphFromAgents,
  listAgentOrphans,
  subtreeKeys,
  type PullRequestLinkRow,
  type WorktreeOwnershipRow,
} from "#domain/ownership.ts";
import type { PrismaClient } from "#generated/prisma/client.ts";
import {
  toAgentRecord,
  toLink,
  toWorktree,
} from "#infrastructure/prisma-mapping.ts";

async function loadAgents(prisma: PrismaClient): Promise<AgentRecord[]> {
  const rows = await prisma.agent.findMany();
  return rows.map((row) => toAgentRecord(row));
}

export async function listPrismaAgentKeys(
  prisma: PrismaClient,
): Promise<readonly AgentKey[]> {
  const rows = await prisma.agent.findMany({ select: { key: true } });
  return rows.map((row) => AgentKeySchema.parse(row.key));
}

export async function listPrismaSubtreeAgents(
  prisma: PrismaClient,
  rootKey: AgentKey,
): Promise<AgentRecord[]> {
  const agents = await loadAgents(prisma);
  const keys = subtreeKeys(rootKey, graphFromAgents(agents));
  return agents.filter((agent) => keys.has(agent.key));
}

export async function getPrismaAgentOwnership(
  prisma: PrismaClient,
  key: AgentKey,
): Promise<AgentOwnership | null> {
  const agents = await loadAgents(prisma);
  if (!agents.some((agent) => agent.key === key)) return null;
  const subtree = [...subtreeKeys(key, graphFromAgents(agents))];
  const [worktreeRows, linkRows] = await Promise.all([
    prisma.agentWorktree.findMany({
      where: { agent: { key: { in: subtree } } },
      include: { agent: { select: { key: true } } },
    }),
    prisma.agentLink.findMany({
      where: {
        kind: { in: [...OWNERSHIP_LINK_KINDS] },
        agent: { key: { in: subtree } },
      },
      include: { agent: { select: { key: true } } },
    }),
  ]);
  return buildAgentOwnership({
    key,
    agents,
    worktrees: worktreeRows.map((row) => {
      const agentKey = AgentKeySchema.parse(row.agent.key);
      return { ...toWorktree(row, agentKey), agentKey };
    }),
    links: linkRows.map((row) => ({
      ...toLink(row),
      agentKey: AgentKeySchema.parse(row.agent.key),
    })),
  });
}

export async function listPrismaOrphans(
  prisma: PrismaClient,
  input: AgentOrphansInput,
): Promise<AgentOrphansOutput> {
  const limit = input.limit ?? 50;
  const agents = await loadAgents(prisma);
  if (input.kind === "worktree") {
    const rows = await prisma.agentWorktree.findMany({
      where: { status: "active" },
      include: { agent: { select: { key: true } } },
    });
    const worktrees: WorktreeOwnershipRow[] = rows.map((row) => ({
      path: row.path,
      hostname: row.hostname,
      machineId: row.machineId,
      agentKey: AgentKeySchema.parse(row.agent.key),
      lastSeenAt: row.lastSeenAt.toISOString(),
      status: "active",
    }));
    return listAgentOrphans({
      kind: "worktree",
      limit,
      agents,
      worktrees,
      links: [],
    });
  }
  const rows = await prisma.agentLink.findMany({
    where: { kind: "pr" },
    include: { agent: { select: { key: true } } },
  });
  const links: PullRequestLinkRow[] = rows.map((row) => ({
    kind: row.kind,
    refId: row.refId,
    title: row.title,
    url: row.url,
    status: row.status,
    agentKey: AgentKeySchema.parse(row.agent.key),
    updatedAt: row.updatedAt.toISOString(),
  }));
  return listAgentOrphans({
    kind: "pr",
    limit,
    agents,
    worktrees: [],
    links,
  });
}
