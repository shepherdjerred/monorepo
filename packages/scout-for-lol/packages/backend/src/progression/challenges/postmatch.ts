import {
  ChallengeContractV1Schema,
  LeaguePuuidSchema,
  challengeNeedsTimeline,
  type LeaguePuuid,
  type CanonicalMatch,
  type MatchCoverage,
  matchCoverageOf,
} from "@scout-for-lol/data";
import {
  scoutChallengeRunRecomputeWorkflowId,
  type ScoutStage,
} from "@scout-for-lol/temporal";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import { launchChallengeRunRecompute } from "#src/progression/challenges/launch.ts";
import { ChallengeSelectedAccountsSchema } from "#src/progression/challenges/run-store.ts";
import { parseProgressionJson } from "#src/progression/json.ts";

export async function challengeMatchNeedsTimeline(
  participantPuuids: readonly LeaguePuuid[],
  db: ExtendedPrismaClient = prisma,
): Promise<boolean> {
  if (participantPuuids.length === 0) return false;
  const activeRuns = await db.challengeRun.findMany({
    where: { activePointer: { isNot: null } },
    select: {
      frozenContractJson: true,
      revisions: {
        orderBy: { revision: "desc" },
        take: 1,
        select: { selectedAccountsJson: true },
      },
    },
  });
  const participants = new Set(participantPuuids);
  return activeRuns.some((run) => {
    const revision = run.revisions[0];
    if (revision === undefined) return false;
    const accounts = parseProgressionJson(
      revision.selectedAccountsJson,
      ChallengeSelectedAccountsSchema,
    );
    if (!accounts.some((account) => participants.has(account.puuid))) {
      return false;
    }
    const contract = parseProgressionJson(
      run.frozenContractJson,
      ChallengeContractV1Schema,
    );
    return challengeNeedsTimeline(contract.matchPredicate);
  });
}

export async function challengeRunIdsForMatch(
  participantPuuids: readonly LeaguePuuid[],
  db: ExtendedPrismaClient = prisma,
): Promise<Set<string>> {
  if (participantPuuids.length === 0) return new Set();
  const activeRuns = await db.challengeRun.findMany({
    where: { activePointer: { isNot: null } },
    select: {
      id: true,
      revisions: {
        orderBy: { revision: "desc" },
        take: 1,
        select: { selectedAccountsJson: true },
      },
    },
  });
  const participants = new Set(participantPuuids);
  const runIds = new Set<string>();
  for (const run of activeRuns) {
    const revision = run.revisions[0];
    if (
      revision !== undefined &&
      parseProgressionJson(
        revision.selectedAccountsJson,
        ChallengeSelectedAccountsSchema,
      ).some((account) => participants.has(account.puuid))
    ) {
      runIds.add(run.id);
    }
  }
  return runIds;
}

export type PreparedChallengeRun = {
  readonly runId: string;
  readonly revision: number;
  readonly timelineRequired: boolean;
};

function timelineRequirementForRevision(
  frozenContractJson: string,
  selectedAccountsJson: string,
  participantPuuids: readonly LeaguePuuid[],
): boolean | null {
  const participants = new Set(participantPuuids);
  const accounts = parseProgressionJson(
    selectedAccountsJson,
    ChallengeSelectedAccountsSchema,
  );
  if (!accounts.some((account) => participants.has(account.puuid))) return null;
  const contract = parseProgressionJson(
    frozenContractJson,
    ChallengeContractV1Schema,
  );
  return challengeNeedsTimeline(contract.matchPredicate);
}

/**
 * A rule flagged `timelineRequired` has nothing to read on a game known only
 * from the end-of-game block, which has no timeline. The game is skipped for
 * that rule, not failed: later recomputes count it as missing timeline
 * evidence. Rules that read only participant stats run.
 */
function skipsForCoverage(
  timelineRequired: boolean,
  coverage: MatchCoverage,
): boolean {
  return timelineRequired && coverage === "end_of_game";
}

async function createMatchRevision(
  db: ExtendedPrismaClient,
  options: {
    readonly runId: string;
    readonly stage: ScoutStage;
    readonly participantPuuids: readonly LeaguePuuid[];
    readonly coverage: MatchCoverage;
  },
): Promise<PreparedChallengeRun | null> {
  return await db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT 1 FROM "ChallengeRun" WHERE "id" = ${options.runId} FOR UPDATE`;
    const current = await tx.challengeRun.findUniqueOrThrow({
      where: { id: options.runId },
      include: { activePointer: true },
    });
    if (current.activePointer === null) return null;
    const latestRevision = await tx.challengeRunRevision.findUniqueOrThrow({
      where: {
        runId_revision: {
          runId: options.runId,
          revision: current.evaluationRevision,
        },
      },
    });
    const timelineRequired = timelineRequirementForRevision(
      current.frozenContractJson,
      latestRevision.selectedAccountsJson,
      options.participantPuuids,
    );
    if (
      timelineRequired === null ||
      skipsForCoverage(timelineRequired, options.coverage)
    ) {
      return null;
    }
    if (latestRevision.revisionState === "waiting_for_evidence") {
      return {
        runId: options.runId,
        revision: latestRevision.revision,
        timelineRequired,
      };
    }
    const updated = await tx.challengeRun.update({
      where: { id: options.runId },
      data: { evaluationRevision: { increment: 1 }, recomputing: true },
    });
    await tx.challengeRunRevision.updateMany({
      where: {
        runId: options.runId,
        revision: { lt: updated.evaluationRevision },
        revisionState: "waiting_for_evidence",
      },
      data: { revisionState: "stale", completedAt: new Date() },
    });
    const workflowId = scoutChallengeRunRecomputeWorkflowId(
      options.stage,
      options.runId,
      updated.evaluationRevision,
    );
    await tx.challengeRunRevision.create({
      data: {
        runId: options.runId,
        revision: updated.evaluationRevision,
        selectedAccountsJson: latestRevision.selectedAccountsJson,
        revisionState: "waiting_for_evidence",
        workflowId,
      },
    });
    return {
      runId: options.runId,
      revision: updated.evaluationRevision,
      timelineRequired,
    };
  });
}

export async function prepareChallengeRunsForMatch(
  match: CanonicalMatch,
  stage: ScoutStage,
  db: ExtendedPrismaClient = prisma,
): Promise<readonly PreparedChallengeRun[]> {
  const participantPuuids = match.metadata.participants.map((puuid) =>
    LeaguePuuidSchema.parse(puuid),
  );
  const coverage = matchCoverageOf(match.metadata);
  const runIds = await challengeRunIdsForMatch(participantPuuids, db);
  const revisions: PreparedChallengeRun[] = [];
  for (const runId of runIds) {
    const revision = await createMatchRevision(db, {
      runId,
      stage,
      participantPuuids,
      coverage,
    });
    if (revision === null) continue;
    revisions.push(revision);
  }
  return revisions;
}

export async function queuePreparedChallengeRuns(
  revisions: readonly PreparedChallengeRun[],
  db: ExtendedPrismaClient = prisma,
): Promise<void> {
  await db.$transaction(async (tx) => {
    for (const revision of revisions) {
      await tx.challengeRunRevision.updateMany({
        where: {
          runId: revision.runId,
          revision: revision.revision,
          revisionState: "waiting_for_evidence",
        },
        data: { revisionState: "queued" },
      });
    }
  });
}

export async function launchPreparedChallengeRuns(
  stage: ScoutStage,
  revisions: readonly PreparedChallengeRun[],
): Promise<void> {
  for (const revision of revisions) {
    await launchChallengeRunRecompute({
      stage,
      runId: revision.runId,
      revision: revision.revision,
    });
  }
}
