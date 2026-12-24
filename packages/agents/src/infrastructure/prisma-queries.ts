import {
  AgentStatusSchema,
  type AgentRecord,
  type DiscoverHit,
  type ListAgentsInput,
  type ListAgentsOutput,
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
import { asJsonRecord, toAgentRecord } from "#infrastructure/prisma-mapping.ts";
import { sortAgentsByLiveness } from "#infrastructure/repository.ts";

/**
 * Agents with `query` as literal text in any one of these fields, ignoring
 * case. The in-memory repository applies the same rule to the same fields.
 * Prisma passes the text to LIKE as a pattern, so its wildcards are escaped.
 */
function matchesAgentQuery(query: string): Prisma.AgentWhereInput {
  const literal = query.replaceAll(/[\\%_]/gu, (match) => `\\${match}`);
  const contains = { contains: literal, mode: "insensitive" as const };
  return {
    OR: [
      { key: contains },
      { name: contains },
      { hostname: contains },
      { machineId: contains },
      { harness: contains },
      { model: contains },
      { sessionId: contains },
      { hcAddress: contains },
      ...["branch", "worktree"].map((field) => ({
        metadata: {
          path: [field],
          string_contains: literal,
          mode: "insensitive" as const,
        },
      })),
    ],
  };
}

export async function listPrismaAgents(
  prisma: PrismaClient,
  input: ListAgentsInput,
): Promise<ListAgentsOutput> {
  const limit = input.limit ?? 50;
  const where: Prisma.AgentWhereInput = {
    ...(input.status === undefined ? {} : { status: input.status }),
    ...(input.initiator === undefined ? {} : { initiator: input.initiator }),
    ...(input.activeOnly === true
      ? { status: { in: [...LIVE_AGENT_STATUSES] } }
      : {}),
    ...(input.harness === undefined ? {} : { harness: input.harness }),
    ...(input.parentKey === undefined ? {} : { parentKey: input.parentKey }),
    // Each of these is an OR, so they must be ANDed rather than spread together.
    AND: [
      ...(input.machine === undefined
        ? []
        : [
            {
              OR: [{ hostname: input.machine }, { machineId: input.machine }],
            },
          ]),
      ...(input.query === undefined ? [] : [matchesAgentQuery(input.query)]),
    ],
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

function eqInsensitiveRef(value: string) {
  return { refId: { equals: value, mode: "insensitive" as const } };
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
      const candidates = [
        ...(parsed.repo === null
          ? []
          : [eqInsensitiveRef(`${parsed.repo}${suffix}`)]),
        eqInsensitiveRef(suffix),
        eqInsensitiveRef(String(parsed.prNumber)),
        ...(parsed.repo === null
          ? [{ refId: { endsWith: suffix, mode: "insensitive" as const } }]
          : []),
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
