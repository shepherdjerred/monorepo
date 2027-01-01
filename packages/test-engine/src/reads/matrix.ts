import type { PrismaClient } from "#generated/prisma/client.ts";
import {
  buildReadinessMatrixFromAggregates,
  type MatrixRunAggregateInput,
} from "@shepherdjerred/test-engine/store/repository-matrix.ts";
import { queryMatrixRunGroups } from "@shepherdjerred/test-engine/store/repository-prisma-queries.ts";
import { percent } from "@shepherdjerred/test-engine/store/repository.ts";
import {
  parseTestClass,
  parseTriggerKind,
} from "@shepherdjerred/test-engine/shared/classification.ts";
import type {
  EvalSuiteSummary,
  ReadinessMatrixRow,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";
import { cancellableRead } from "./cancellable-read.ts";

/**
 * The runs whose stored executions the matrix needs. An e2e run is split by
 * runner, so each one counts. Any other cell takes its status from the run row
 * and shows a case count for its latest run only.
 */
function selectMatrixRunIds(
  runs: readonly Pick<
    MatrixRunAggregateInput,
    "id" | "testClass" | "trigger" | "startedAt"
  >[],
): string[] {
  const ids: string[] = [];
  const latest = new Map<string, (typeof runs)[number]>();
  for (const run of runs) {
    const testClass = parseTestClass(run.testClass);
    if (testClass === "e2e") {
      ids.push(run.id);
      continue;
    }
    const cell = `${testClass}\0${parseTriggerKind(run.trigger)}`;
    const current = latest.get(cell);
    if (
      current === undefined ||
      run.startedAt.getTime() > current.startedAt.getTime()
    ) {
      latest.set(cell, run);
    }
  }
  return [...ids, ...[...latest.values()].map((run) => run.id)];
}

export async function loadReadinessMatrix(
  prisma: PrismaClient,
  signal: AbortSignal,
  input: {
    readonly cutoff: Date;
    readonly evalSuites: readonly EvalSuiteSummary[];
  },
): Promise<ReadinessMatrixRow[]> {
  const { cutoff, evalSuites } = input;
  const runs = await prisma.testRun.findMany({
    where: { startedAt: { gte: cutoff } },
    select: {
      id: true,
      pipelineNumber: true,
      workflow: true,
      testClass: true,
      trigger: true,
      status: true,
      durationMs: true,
      startedAt: true,
      coverageRun: { select: { totalLines: true, coveredLines: true } },
    },
  });

  const groupsByRun = await cancellableRead(prisma, signal, (tx) =>
    queryMatrixRunGroups(tx, selectMatrixRunIds(runs)),
  );

  const aggregateRuns: MatrixRunAggregateInput[] = runs.map((run) => {
    const groups = groupsByRun.get(run.id);
    return {
      id: run.id,
      pipelineNumber: run.pipelineNumber,
      workflow: run.workflow,
      testClass: run.testClass,
      trigger: run.trigger,
      status: run.status,
      durationMs: run.durationMs,
      startedAt: run.startedAt,
      lineCoveragePct:
        run.coverageRun === null
          ? null
          : percent(run.coverageRun.coveredLines, run.coverageRun.totalLines),
      totalCases: groups?.totalCases ?? 0,
      browserGroup: groups?.browserGroup ?? null,
      nonBrowserGroup: groups?.nonBrowserGroup ?? null,
    };
  });

  return buildReadinessMatrixFromAggregates({
    runs: aggregateRuns,
    evalSuites,
  });
}
