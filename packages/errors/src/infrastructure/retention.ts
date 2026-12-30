import type { Prisma, PrismaClient } from "#generated/prisma/client.ts";
import {
  findInMemoryProject,
  type InMemoryStore,
} from "#infrastructure/in-memory-store.ts";
import { findProjectRow } from "#infrastructure/prisma-mutations.ts";
import {
  parseIssueLookup,
  TWENTY_FOUR_HOURS_MS,
  type ResolvedUrlConfig,
} from "#infrastructure/repository-helpers.ts";
import type {
  IssueState,
  RetentionPolicyInput,
  RetentionPolicyResponse,
} from "#shared/contract.ts";

const ELIGIBLE_STATES: readonly IssueState[] = [
  "RESOLVED",
  "RESOLVED_NEXT_RELEASE",
  "MUTED",
];
const ELIGIBLE_STATE_SET = new Set<IssueState>(ELIGIBLE_STATES);
const MAX_SAMPLE_ISSUE_IDS = 20;

type RetentionCounts = {
  readonly eligibleIssueCount: number;
  readonly eligibleEventCount: number;
  readonly deletedIssueCount: number;
  readonly deletedEventCount: number;
  readonly sampleIssueIds: string[];
  readonly hasMore: boolean;
};

const ZERO_COUNTS: RetentionCounts = {
  eligibleIssueCount: 0,
  eligibleEventCount: 0,
  deletedIssueCount: 0,
  deletedEventCount: 0,
  sampleIssueIds: [],
  hasMore: false,
};

function buildRetentionResponse(
  input: RetentionPolicyInput,
  cutoff: Date,
  counts: RetentionCounts = ZERO_COUNTS,
): RetentionPolicyResponse {
  return {
    dryRun: input.dryRun,
    cutoff: cutoff.toISOString(),
    retentionDays: input.retentionDays,
    batchSize: input.batchSize,
    ...counts,
  };
}

function parseExclusions(refs: readonly string[] | undefined) {
  const uuids: string[] = [];
  const numbers: number[] = [];
  for (const ref of refs ?? []) {
    const lookup = parseIssueLookup(ref);
    if (lookup?.kind === "uuid") uuids.push(lookup.id);
    else if (lookup?.kind === "number") numbers.push(lookup.number);
  }
  return { uuids, numbers };
}

export async function runPrismaRetention(
  prisma: PrismaClient,
  urls: ResolvedUrlConfig,
  input: RetentionPolicyInput,
): Promise<RetentionPolicyResponse> {
  const cutoff = new Date(
    urls.now().getTime() - input.retentionDays * TWENTY_FOUR_HOURS_MS,
  );
  let projectIdFilter: number | undefined;
  if (input.project !== undefined && input.project.length > 0) {
    const project = await findProjectRow(prisma, input.project);
    if (project === null) return buildRetentionResponse(input, cutoff);
    projectIdFilter = project.id;
  }

  const excluded = parseExclusions(input.excludeIssueIds);
  const where: Prisma.IssueWhereInput = {
    ...(projectIdFilter === undefined ? {} : { projectId: projectIdFilter }),
    state: { in: [...ELIGIBLE_STATES] },
    trackerIssueIdentifier: null,
    lastSeen: { lt: cutoff },
    ...(excluded.uuids.length > 0 ? { id: { notIn: excluded.uuids } } : {}),
    ...(excluded.numbers.length > 0
      ? { number: { notIn: excluded.numbers } }
      : {}),
  };

  const [eligibleIssueCount, candidates] = await Promise.all([
    prisma.issue.count({ where }),
    prisma.issue.findMany({
      where,
      orderBy: [{ lastSeen: "asc" }, { id: "asc" }],
      take: input.batchSize + 1,
      select: { id: true },
    }),
  ]);
  const hasMore = candidates.length > input.batchSize;
  const batchIds = candidates.slice(0, input.batchSize).map((row) => row.id);
  if (batchIds.length === 0) return buildRetentionResponse(input, cutoff);

  if (input.dryRun) {
    const eligibleEventCount = await prisma.event.count({
      where: { issueId: { in: batchIds } },
    });
    return buildRetentionResponse(input, cutoff, {
      eligibleIssueCount,
      eligibleEventCount,
      deletedIssueCount: 0,
      deletedEventCount: 0,
      sampleIssueIds: batchIds.slice(0, MAX_SAMPLE_ISSUE_IDS),
      hasMore,
    });
  }

  const deleted = await prisma.$transaction(
    async (
      tx,
    ): Promise<
      Pick<
        RetentionCounts,
        "deletedIssueCount" | "deletedEventCount" | "sampleIssueIds"
      >
    > => {
      const stillEligible = await tx.issue.findMany({
        where: { AND: [where, { id: { in: batchIds } }] },
        select: { id: true },
      });
      const deleteIds = stillEligible.map((row) => row.id);
      if (deleteIds.length === 0) {
        return {
          deletedIssueCount: 0,
          deletedEventCount: 0,
          sampleIssueIds: [],
        };
      }
      const byProject = await tx.event.groupBy({
        by: ["projectId"],
        where: { issueId: { in: deleteIds } },
        _count: { _all: true },
      });
      const deletedEventCount = byProject.reduce(
        (sum, row) => sum + row._count._all,
        0,
      );
      const { count } = await tx.issue.deleteMany({
        where: { id: { in: deleteIds } },
      });
      for (const row of byProject) {
        const project = await tx.project.findUnique({
          where: { id: row.projectId },
          select: { storedEventCount: true },
        });
        if (project !== null) {
          await tx.project.update({
            where: { id: row.projectId },
            data: {
              storedEventCount: Math.max(
                0,
                project.storedEventCount - row._count._all,
              ),
            },
          });
        }
      }
      return {
        deletedIssueCount: count,
        deletedEventCount,
        sampleIssueIds: deleteIds.slice(0, MAX_SAMPLE_ISSUE_IDS),
      };
    },
  );

  return buildRetentionResponse(input, cutoff, {
    eligibleIssueCount,
    eligibleEventCount: deleted.deletedEventCount,
    ...deleted,
    hasMore,
  });
}

function countInMemoryBatchEvents(
  store: InMemoryStore,
  batchIdSet: ReadonlySet<string>,
) {
  const eventCountsByProject = new Map<number, number>();
  let eligibleEventCount = 0;
  for (const event of store.events.values()) {
    if (batchIdSet.has(event.issueId)) {
      eligibleEventCount += 1;
      eventCountsByProject.set(
        event.projectId,
        (eventCountsByProject.get(event.projectId) ?? 0) + 1,
      );
    }
  }
  return { eligibleEventCount, eventCountsByProject };
}

function deleteInMemoryBatch(
  store: InMemoryStore,
  batchIds: readonly string[],
  batchIdSet: ReadonlySet<string>,
  eventCountsByProject: ReadonlyMap<number, number>,
): void {
  for (const event of store.events.values()) {
    if (batchIdSet.has(event.issueId)) {
      store.events.delete(event.id);
      store.eventKeyIndex.delete(`${String(event.projectId)}:${event.eventId}`);
    }
  }
  for (const [key, fp] of store.fingerprints.entries()) {
    if (batchIdSet.has(fp.issueId)) store.fingerprints.delete(key);
  }
  for (const [key, outbox] of store.outbox.entries()) {
    if (batchIdSet.has(outbox.issueId)) store.outbox.delete(key);
  }
  for (const id of batchIds) store.issues.delete(id);
  for (const [projectId, removedEvents] of eventCountsByProject.entries()) {
    const project = store.projects.get(projectId);
    if (project !== undefined) {
      store.projects.set(projectId, {
        ...project,
        storedEventCount: Math.max(0, project.storedEventCount - removedEvents),
      });
    }
  }
}

export function runInMemoryRetention(
  store: InMemoryStore,
  input: RetentionPolicyInput,
): RetentionPolicyResponse {
  const cutoff = new Date(
    store.urls.now().getTime() - input.retentionDays * TWENTY_FOUR_HOURS_MS,
  );
  let projectIdFilter: number | undefined;
  if (input.project !== undefined && input.project.length > 0) {
    const project = findInMemoryProject(store, input.project);
    if (project === null) return buildRetentionResponse(input, cutoff);
    projectIdFilter = project.id;
  }

  const excluded = parseExclusions(input.excludeIssueIds);
  const excludedUuids = new Set(excluded.uuids);
  const excludedNumbers = new Set(excluded.numbers);
  const eligible = [...store.issues.values()]
    .filter(
      (issue) =>
        (projectIdFilter === undefined ||
          issue.projectId === projectIdFilter) &&
        ELIGIBLE_STATE_SET.has(issue.state) &&
        issue.trackerIssueIdentifier === null &&
        issue.lastSeen.getTime() < cutoff.getTime() &&
        !excludedUuids.has(issue.id) &&
        !excludedNumbers.has(issue.number),
    )
    .sort(
      (a, b) =>
        a.lastSeen.getTime() - b.lastSeen.getTime() || a.id.localeCompare(b.id),
    );
  if (eligible.length === 0) return buildRetentionResponse(input, cutoff);

  const hasMore = eligible.length > input.batchSize;
  const batchIds = eligible.slice(0, input.batchSize).map((issue) => issue.id);
  const batchIdSet = new Set(batchIds);
  const sampleIssueIds = batchIds.slice(0, MAX_SAMPLE_ISSUE_IDS);
  const { eligibleEventCount, eventCountsByProject } = countInMemoryBatchEvents(
    store,
    batchIdSet,
  );

  if (input.dryRun) {
    return buildRetentionResponse(input, cutoff, {
      eligibleIssueCount: eligible.length,
      eligibleEventCount,
      deletedIssueCount: 0,
      deletedEventCount: 0,
      sampleIssueIds,
      hasMore,
    });
  }

  deleteInMemoryBatch(store, batchIds, batchIdSet, eventCountsByProject);
  return buildRetentionResponse(input, cutoff, {
    eligibleIssueCount: eligible.length,
    eligibleEventCount,
    deletedIssueCount: batchIds.length,
    deletedEventCount: eligibleEventCount,
    sampleIssueIds,
    hasMore,
  });
}
