import { pullRequestRefCandidates } from "@shepherdjerred/agent-identity/pr-ownership-contract";
import type {
  AgentLinkKind,
  LinksByKindInput,
  LinksByKindOutput,
  LinksByRefInput,
  LinksByRefOutput,
  LinkWithAgent,
} from "#shared/contract.ts";
import type { Prisma, PrismaClient } from "#generated/prisma/client.ts";
import { toAgentRecord, toLink } from "#infrastructure/prisma-mapping.ts";

function buildLinkRefWhere(
  kind: AgentLinkKind,
  refId: string,
): Prisma.AgentLinkWhereInput {
  if (kind !== "pr") return { kind, refId };
  const candidates = pullRequestRefCandidates(refId);
  if (candidates.length <= 1) return { kind, refId };
  return {
    kind,
    OR: candidates.map((candidate) => ({
      refId: { equals: candidate, mode: "insensitive" as const },
    })),
  };
}

function buildKindRefFilter(
  kind: AgentLinkKind,
  refIds: readonly string[],
): Prisma.AgentLinkWhereInput {
  if (kind !== "pr") return { refId: { in: [...refIds] } };
  const expanded = new Set<string>();
  for (const ref of refIds) {
    for (const candidate of pullRequestRefCandidates(ref)) {
      expanded.add(candidate);
    }
  }
  return {
    OR: [...expanded].map((candidate) => ({
      refId: { equals: candidate, mode: "insensitive" as const },
    })),
  };
}

async function collectDerivedPrismaLinks(
  prisma: PrismaClient,
  seedIds: readonly string[],
): Promise<LinkWithAgent[]> {
  const derivedLinks: LinkWithAgent[] = [];
  let frontier = [...seedIds];
  const seen = new Set<string>(frontier);
  for (let depth = 0; depth < 5 && frontier.length > 0; depth += 1) {
    const nextRows = await prisma.agentLink.findMany({
      where: { viaLinkId: { in: frontier } },
      include: { agent: true },
      orderBy: { updatedAt: "desc" },
    });
    const nextFrontier: string[] = [];
    for (const row of nextRows) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      nextFrontier.push(row.id);
      derivedLinks.push({ ...toLink(row), agent: toAgentRecord(row.agent) });
    }
    frontier = nextFrontier;
  }
  return derivedLinks;
}

export async function findPrismaLinksByRef(
  prisma: PrismaClient,
  input: LinksByRefInput,
): Promise<LinksByRefOutput> {
  const directRows = await prisma.agentLink.findMany({
    where: buildLinkRefWhere(input.kind, input.refId),
    include: { agent: true },
    orderBy: { updatedAt: "desc" },
  });
  const links: LinkWithAgent[] = directRows.map((row) => ({
    ...toLink(row),
    agent: toAgentRecord(row.agent),
  }));
  const derivedLinks =
    input.includeDerived !== false && directRows.length > 0
      ? await collectDerivedPrismaLinks(
          prisma,
          directRows.map((row) => row.id),
        )
      : [];
  return { links, derivedLinks };
}

export async function listPrismaLinksByKind(
  prisma: PrismaClient,
  input: LinksByKindInput,
): Promise<LinksByKindOutput> {
  const limit = input.limit ?? 500;
  const refFilter =
    input.refIds !== undefined && input.refIds.length > 0
      ? buildKindRefFilter(input.kind, input.refIds)
      : {};
  const rows = await prisma.agentLink.findMany({
    where: {
      kind: input.kind,
      ...(input.updatedAfter === undefined
        ? {}
        : { updatedAt: { gte: new Date(input.updatedAfter) } }),
      ...refFilter,
    },
    include: { agent: true },
    orderBy: { updatedAt: "desc" },
    take: limit,
  });

  return {
    items: rows.map((row) => ({
      ...toLink(row),
      agent: toAgentRecord(row.agent),
    })),
  };
}

export function createPrismaLinkQueries(prisma: PrismaClient): {
  readonly findLinksByRef: (
    input: LinksByRefInput,
  ) => Promise<LinksByRefOutput>;
  readonly listLinksByKind: (
    input: LinksByKindInput,
  ) => Promise<LinksByKindOutput>;
} {
  return {
    findLinksByRef: (input) => findPrismaLinksByRef(prisma, input),
    listLinksByKind: (input) => listPrismaLinksByKind(prisma, input),
  };
}
