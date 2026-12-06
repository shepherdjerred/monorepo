import {
  ChallengeContractV1Schema,
  ChallengeCoverageSchema,
  ChallengeProgressSchema,
} from "@scout-for-lol/data";
import type {
  ScoutChallengeRunRecomputeInput,
  ScoutChallengeRunRecomputePageResult,
} from "@scout-for-lol/temporal";
import type { ScoutChallengeRunRecomputeResult } from "@scout-for-lol/temporal/contracts";
import { prisma } from "#src/database/index.ts";
import { evaluateChallengeContractInDuckDb } from "#src/progression/challenges/duckdb-evaluator.ts";
import { ChallengeSelectedAccountsSchema } from "#src/progression/challenges/run-store.ts";
import { parseProgressionJson } from "#src/progression/json.ts";
import {
  challengeMissingTimelineMatches,
  challengeRecomputeDuration,
  challengeRunCompletions,
} from "#src/metrics/progression.ts";

function progressCompleted(
  progress: ReturnType<typeof ChallengeProgressSchema.parse>,
): boolean {
  return progress.completed;
}

async function markRevisionFailure(
  input: ScoutChallengeRunRecomputeInput,
  error: unknown,
  options?: { readonly terminal: boolean },
): Promise<void> {
  const terminal = options?.terminal ?? false;
  const revision = await prisma.challengeRunRevision.findUnique({
    where: {
      runId_revision: { runId: input.runId, revision: input.revision },
    },
    select: { startedAt: true, createdAt: true },
  });
  await prisma.$transaction([
    prisma.challengeRunRevision.updateMany({
      where: { runId: input.runId, revision: input.revision },
      data: {
        revisionState: terminal ? "failed" : "running",
        errorMessage: error instanceof Error ? error.message : String(error),
      },
    }),
    prisma.challengeRun.updateMany({
      where: {
        id: input.runId,
        evaluationRevision: input.revision,
        runState: { not: "archived" },
      },
      data: {
        runState: terminal ? "failed" : "active",
        recomputing: !terminal,
      },
    }),
  ]);
  const startedAt = revision?.startedAt ?? revision?.createdAt;
  if (startedAt !== undefined) {
    challengeRecomputeDuration.observe(
      { status: "failed" },
      (Date.now() - startedAt.getTime()) / 1000,
    );
  }
}

export async function markChallengeRunRecomputeFailure(
  input: ScoutChallengeRunRecomputeInput,
): Promise<void> {
  await markRevisionFailure(
    input,
    new Error("Challenge recomputation exhausted activity retries"),
    { terminal: true },
  );
}

/**
 * Evaluate an entire `ChallengeRunRevision` directly in DuckDB over the shared
 * admitted match/timeline contract runtime and commit its `ChallengeRunSnapshot`
 * without paging per-match rows through PostgreSQL.
 */
export async function recomputeChallengeRun(
  input: ScoutChallengeRunRecomputeInput,
  options?: { readonly lakeDir?: string },
): Promise<ScoutChallengeRunRecomputeResult> {
  try {
    const [run, revision] = await Promise.all([
      prisma.challengeRun.findUniqueOrThrow({ where: { id: input.runId } }),
      prisma.challengeRunRevision.findUniqueOrThrow({
        where: {
          runId_revision: { runId: input.runId, revision: input.revision },
        },
      }),
    ]);
    if (
      run.evaluationRevision !== input.revision ||
      run.runState === "archived"
    ) {
      await prisma.challengeRunRevision.update({
        where: { id: revision.id },
        data: { revisionState: "stale", completedAt: new Date() },
      });
      return { evaluatedMatches: 0 };
    }
    if (revision.revisionState === "ready") {
      return { evaluatedMatches: 0 };
    }

    const startedAt = revision.startedAt ?? new Date();
    await prisma.$transaction([
      prisma.challengeRunRevision.update({
        where: { id: revision.id },
        data: {
          revisionState: "running",
          startedAt,
          errorMessage: null,
        },
      }),
      prisma.challengeRun.updateMany({
        where: { id: input.runId, evaluationRevision: input.revision },
        data: { runState: "active", recomputing: true },
      }),
    ]);

    const contract = parseProgressionJson(
      run.frozenContractJson,
      ChallengeContractV1Schema,
    );
    const accounts = parseProgressionJson(
      revision.selectedAccountsJson,
      ChallengeSelectedAccountsSchema,
    );
    const evaluated = await evaluateChallengeContractInDuckDb({
      contract,
      puuids: accounts.map((account) => account.puuid),
      startAt: run.originalStartAt,
      selectedPeriod: {
        startAt: run.originalStartAt.toISOString(),
        endAt: null,
      },
      ...(options?.lakeDir === undefined ? {} : { lakeDir: options.lakeDir }),
    });
    const progress = ChallengeProgressSchema.parse(evaluated.progress);
    const coverage = ChallengeCoverageSchema.parse(evaluated.coverage);
    const evaluatedThroughAt =
      evaluated.evaluatedThroughAt ?? run.originalStartAt;
    const completedAt = progressCompleted(progress) ? new Date() : null;

    const applied = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM "ChallengeRun" WHERE "id" = ${input.runId} FOR UPDATE`;
      const current = await tx.challengeRun.findUniqueOrThrow({
        where: { id: input.runId },
      });
      if (
        current.evaluationRevision !== input.revision ||
        current.runState === "archived"
      ) {
        await tx.challengeRunRevision.update({
          where: {
            runId_revision: { runId: input.runId, revision: input.revision },
          },
          data: {
            revisionState: "stale",
            completedAt: new Date(),
            errorMessage: null,
          },
        });
        return false;
      }
      const snapshot = await tx.challengeRunSnapshot.upsert({
        where: {
          runId_revision: { runId: input.runId, revision: input.revision },
        },
        create: {
          runId: input.runId,
          revision: input.revision,
          progressJson: JSON.stringify(progress),
          coverageJson: JSON.stringify(coverage),
          evaluatedThroughAt,
          completedAt,
        },
        update: {
          progressJson: JSON.stringify(progress),
          coverageJson: JSON.stringify(coverage),
          evaluatedThroughAt,
          completedAt,
        },
      });
      await tx.challengeRun.update({
        where: { id: input.runId },
        data: {
          currentSnapshotId: snapshot.id,
          recomputing: false,
          runState: completedAt === null ? "active" : "completed",
          completedAt,
        },
      });
      await tx.challengeRunRevision.update({
        where: {
          runId_revision: { runId: input.runId, revision: input.revision },
        },
        data: {
          revisionState: "ready",
          completedAt: new Date(),
          errorMessage: null,
        },
      });
      if (completedAt !== null) {
        await tx.challengeActiveRun.deleteMany({
          where: { runId: input.runId },
        });
      }
      return true;
    });

    if (applied) {
      challengeMissingTimelineMatches.inc(coverage.missingTimelineEvidence);
      challengeRecomputeDuration.observe(
        { status: "ready" },
        (Date.now() - startedAt.getTime()) / 1000,
      );
      if (completedAt !== null) challengeRunCompletions.inc();
    }
    return { evaluatedMatches: coverage.evaluatedMatchCount };
  } catch (error) {
    await markRevisionFailure(input, error);
    throw error;
  }
}

/**
 * Compatibility entrypoint for in-flight pre-patch Temporal executions: runs
 * the direct DuckDB evaluation once and reports `complete: true` so the legacy
 * paging loop terminates without writing to dormant evidence/cursor tables.
 */
export async function recomputeChallengeRunPage(
  input: ScoutChallengeRunRecomputeInput,
): Promise<ScoutChallengeRunRecomputePageResult> {
  const result = await recomputeChallengeRun(input);
  return {
    complete: true,
    evaluatedMatches: result.evaluatedMatches,
  };
}
