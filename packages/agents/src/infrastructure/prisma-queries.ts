import {
  AgentStatusSchema,
  type AgentKey,
  type AgentPlan,
  type AgentRecord,
  type DiscoverHit,
  type LinksByRefInput,
  type LinksByRefOutput,
  type LinkWithAgent,
  type ListAgentsInput,
  type ListAgentsOutput,
  type ListPlansInput,
  type ParsedAgentTarget,
  type ResolveTargetOutput,
} from "#shared/contract.ts";
import { LIVE_AGENT_STATUSES, isLiveAgentStatus } from "#domain/staleness.ts";
import { parseAgentTarget } from "#domain/target.ts";
import type {
  Agent as PrismaAgentRow,
  Prisma,
  PrismaClient,
} from "#generated/prisma/client.ts";
import { fetchPrismaListEnrichments } from "#infrastructure/prisma-list-enrichments.ts";
import {
  asJsonRecord,
  toAgentRecord,
  toLink,
  toPlan,
} from "#infrastructure/prisma-mapping.ts";
import {
  sortAgentsByLiveness,
  type AgentsRepository,
} from "#infrastructure/repository.ts";

export async function listPrismaAgents(
  prisma: PrismaClient,
  input: ListAgentsInput,
): Promise<ListAgentsOutput> {
  const limit = input.limit ?? 50;
  const where: Prisma.AgentWhereInput = {
    ...(input.status === undefined ? {} : { status: input.status }),
    ...(input.activeOnly === true
      ? { status: { in: [...LIVE_AGENT_STATUSES] } }
      : {}),
    ...(input.machine === undefined
      ? {}
      : { OR: [{ hostname: input.machine }, { machineId: input.machine }] }),
    ...(input.harness === undefined ? {} : { harness: input.harness }),
    ...(input.parentKey === undefined ? {} : { parentKey: input.parentKey }),
    ...(input.query === undefined
      ? {}
      : {
          OR: [
            { key: { contains: input.query, mode: "insensitive" } },
            { name: { contains: input.query, mode: "insensitive" } },
            { hostname: { contains: input.query, mode: "insensitive" } },
            { model: { contains: input.query, mode: "insensitive" } },
            { sessionId: { contains: input.query, mode: "insensitive" } },
            { hcAddress: { contains: input.query, mode: "insensitive" } },
          ],
        }),
  };

  let cursorFilter: Prisma.AgentWhereInput | undefined;
  if (input.cursor !== undefined) {
    const cursorRow = await prisma.agent.findUnique({
      where: { key: input.cursor },
      select: { lastHeartbeatAt: true, key: true },
    });
    if (cursorRow !== null) {
      cursorFilter = {
        OR: [
          { lastHeartbeatAt: { lt: cursorRow.lastHeartbeatAt } },
          {
            lastHeartbeatAt: cursorRow.lastHeartbeatAt,
            key: { gt: cursorRow.key },
          },
        ],
      };
    }
  }

  const combinedWhere: Prisma.AgentWhereInput =
    cursorFilter === undefined ? where : { AND: [where, cursorFilter] };
  const [total, rows] = await Promise.all([
    prisma.agent.count({ where }),
    prisma.agent.findMany({
      where: combinedWhere,
      orderBy: [{ lastHeartbeatAt: "desc" }, { key: "asc" }],
      take: limit + 1,
    }),
  ]);
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  const last = page.at(-1);
  const { countsByKey, prioritiesByKey, topLinksByKey } =
    await fetchPrismaListEnrichments(prisma, page);
  return {
    items: page.map((row) => toAgentRecord(row)),
    nextCursor: hasMore && last !== undefined ? last.key : null,
    total,
    countsByKey,
    prioritiesByKey,
    topLinksByKey,
    usageByKey: {},
  };
}

async function fetchTargetRows(
  prisma: PrismaClient,
  parsed: ParsedAgentTarget,
): Promise<{ readonly rows: PrismaAgentRow[]; readonly matchedVia: string }> {
  switch (parsed.kind) {
    case "agent_key": {
      const row = await prisma.agent.findUnique({
        where: { key: parsed.agentKey },
      });
      return { rows: row === null ? [] : [row], matchedVia: parsed.kind };
    }
    case "tracker_issue":
    case "forum_post":
    case "incident": {
      const links = await prisma.agentLink.findMany({
        where: {
          kind: parsed.kind,
          refId: { equals: parsed.refId, mode: "insensitive" },
        },
        include: { agent: true },
      });
      return {
        rows: links.map((link) => link.agent),
        matchedVia: `link:${parsed.kind}`,
      };
    }
    case "pr": {
      const suffix = `#${String(parsed.prNumber)}`;
      const candidates =
        parsed.repo === null
          ? [
              { refId: { equals: suffix, mode: "insensitive" as const } },
              {
                refId: {
                  equals: String(parsed.prNumber),
                  mode: "insensitive" as const,
                },
              },
              { refId: { endsWith: suffix, mode: "insensitive" as const } },
            ]
          : [
              {
                refId: {
                  equals: `${parsed.repo}${suffix}`,
                  mode: "insensitive" as const,
                },
              },
              { refId: { equals: suffix, mode: "insensitive" as const } },
              {
                refId: {
                  equals: String(parsed.prNumber),
                  mode: "insensitive" as const,
                },
              },
            ];
      const links = await prisma.agentLink.findMany({
        where: { kind: "pr", OR: candidates },
        include: { agent: true },
      });
      return { rows: links.map((link) => link.agent), matchedVia: "link:pr" };
    }
    case "hc_address": {
      const orClauses: Prisma.AgentWhereInput[] = [
        { hcAddress: parsed.hcAddress },
      ];
      if (parsed.coreId !== null && parsed.terminalId !== null) {
        orClauses.push({
          herdrCoreId: parsed.coreId,
          hcTerminal: parsed.terminalId,
        });
      }
      const rows = await prisma.agent.findMany({ where: { OR: orClauses } });
      return { rows, matchedVia: parsed.kind };
    }
    case "worktree": {
      const worktrees = await prisma.agentWorktree.findMany({
        where: {
          path: parsed.path,
          OR: [{ hostname: parsed.hostname }, { machineId: parsed.hostname }],
        },
        include: { agent: true },
      });
      return {
        rows: worktrees.map((wt) => wt.agent),
        matchedVia: parsed.kind,
      };
    }
    case "query": {
      const rows = await prisma.agent.findMany({
        where: {
          OR: [
            { key: { contains: parsed.query, mode: "insensitive" } },
            { name: { contains: parsed.query, mode: "insensitive" } },
            { sessionId: { contains: parsed.query, mode: "insensitive" } },
          ],
        },
        take: 25,
      });
      return { rows, matchedVia: parsed.kind };
    }
  }
}

export async function resolvePrismaTarget(
  prisma: PrismaClient,
  target: string,
): Promise<ResolveTargetOutput> {
  const parsed = parseAgentTarget(target);
  const { rows, matchedVia } = await fetchTargetRows(prisma, parsed);
  const unique = new Map<string, AgentRecord>();
  for (const row of rows) unique.set(row.key, toAgentRecord(row));
  const agents = sortAgentsByLiveness([...unique.values()]);
  return {
    parsed,
    agents,
    primaryAgent: agents[0] ?? null,
    matchedVia,
  };
}

export async function findPrismaLinksByRef(
  prisma: PrismaClient,
  input: LinksByRefInput,
): Promise<LinksByRefOutput> {
  const { kind } = input;
  const directRows = await prisma.agentLink.findMany({
    where: { kind, refId: input.refId },
    include: { agent: true },
    orderBy: { updatedAt: "desc" },
  });
  const links: LinkWithAgent[] = directRows.map((row) => ({
    ...toLink(row),
    agent: toAgentRecord(row.agent),
  }));

  const derivedLinks: LinkWithAgent[] = [];
  if (input.includeDerived !== false && directRows.length > 0) {
    let frontier = directRows.map((row) => row.id);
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
        derivedLinks.push({
          ...toLink(row),
          agent: toAgentRecord(row.agent),
        });
      }
      frontier = nextFrontier;
    }
  }
  return { links, derivedLinks };
}

export async function searchPrismaEntities(
  prisma: PrismaClient,
  options: {
    readonly query: string;
    readonly includeHistorical: boolean;
    readonly limit: number;
  },
): Promise<DiscoverHit[]> {
  const { query, includeHistorical, limit } = options;
  const needle = query.toLowerCase();
  const [agents, links, worktrees, plans] = await Promise.all([
    prisma.agent.findMany({
      where: {
        ...(includeHistorical
          ? {}
          : { status: { in: [...LIVE_AGENT_STATUSES] } }),
        OR: [
          { key: { contains: query, mode: "insensitive" } },
          { name: { contains: query, mode: "insensitive" } },
          { hostname: { contains: query, mode: "insensitive" } },
          { harness: { contains: query, mode: "insensitive" } },
          { model: { contains: query, mode: "insensitive" } },
          { hcAddress: { contains: query, mode: "insensitive" } },
        ],
      },
      orderBy: { lastHeartbeatAt: "desc" },
      take: limit,
    }),
    prisma.agentLink.findMany({
      where: {
        ...(includeHistorical
          ? {}
          : { agent: { status: { in: [...LIVE_AGENT_STATUSES] } } }),
        OR: [
          { refId: { contains: query, mode: "insensitive" } },
          { title: { contains: query, mode: "insensitive" } },
          { url: { contains: query, mode: "insensitive" } },
          { kind: { contains: query, mode: "insensitive" } },
        ],
      },
      include: { agent: { select: { key: true } } },
      orderBy: { updatedAt: "desc" },
      take: limit,
    }),
    prisma.agentWorktree.findMany({
      where: {
        OR: [
          { path: { contains: query, mode: "insensitive" } },
          { branch: { contains: query, mode: "insensitive" } },
          { hostname: { contains: query, mode: "insensitive" } },
          { repo: { contains: query, mode: "insensitive" } },
        ],
      },
      include: { agent: { select: { key: true } } },
      orderBy: { lastSeenAt: "desc" },
      take: limit,
    }),
    prisma.agentPlan.findMany({
      where: {
        OR: [
          { title: { contains: query, mode: "insensitive" } },
          { sourcePath: { contains: query, mode: "insensitive" } },
          { sha256: { contains: query, mode: "insensitive" } },
        ],
      },
      include: { agent: { select: { key: true } } },
      orderBy: { updatedAt: "desc" },
      take: limit,
    }),
  ]);

  const hits: DiscoverHit[] = [
    ...agents.map<DiscoverHit>((agent) => {
      const status = AgentStatusSchema.parse(agent.status);
      const live = isLiveAgentStatus(status);
      const meta = asJsonRecord(agent.metadata);
      const branch = typeof meta["branch"] === "string" ? meta["branch"] : null;
      return {
        kind: live ? "active_agent" : "historical_agent",
        id: agent.id,
        title: agent.name,
        subtitle: [agent.harness, agent.hostname, branch]
          .flatMap((part) => (part === null ? [] : [part]))
          .join(" · "),
        agentKey: agent.key,
        ref: agent.key,
        url: null,
        excerpt: agent.model ?? status,
        timestamp: agent.lastHeartbeatAt.toISOString(),
        score: live ? 100 : 60,
      };
    }),
    ...links.map<DiscoverHit>((link) => ({
      kind: "link",
      id: link.id,
      title: link.title ?? `${link.kind} ${link.refId}`,
      subtitle: `${link.kind} · ${link.refId}`,
      agentKey: link.agent.key,
      ref: link.refId,
      url: link.url,
      excerpt: link.status,
      timestamp: link.updatedAt.toISOString(),
      score: link.refId.toLowerCase() === needle ? 95 : 75,
    })),
    ...worktrees.map<DiscoverHit>((wt) => ({
      kind: "worktree",
      id: wt.id,
      title: `${wt.hostname}:${wt.path}`,
      subtitle: wt.branch ?? wt.repo,
      agentKey: wt.agent.key,
      ref: wt.path,
      url: null,
      excerpt: wt.status,
      timestamp: wt.lastSeenAt.toISOString(),
      score: 70,
    })),
    ...plans.map<DiscoverHit>((plan) => ({
      kind: "plan",
      id: plan.id,
      title: plan.title,
      subtitle: plan.sourcePath,
      agentKey: plan.agent.key,
      ref: plan.id,
      url: plan.artifactUrl,
      excerpt: `${String(plan.bytes)} bytes`,
      timestamp: plan.updatedAt.toISOString(),
      score: 72,
    })),
  ];

  return hits
    .toSorted((left, right) =>
      right.score === left.score
        ? (right.timestamp ?? "").localeCompare(left.timestamp ?? "")
        : right.score - left.score,
    )
    .slice(0, limit);
}

export function createPrismaPlanQueries(
  prisma: PrismaClient,
): Pick<
  AgentsRepository,
  "findPlanById" | "findPlanByAgentAndPath" | "listPlans"
> {
  return {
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
  };
}
