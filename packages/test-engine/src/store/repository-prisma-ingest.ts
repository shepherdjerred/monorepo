import { Prisma, type PrismaClient } from "#generated/prisma/client.ts";
import { TRANSACTION_OPTIONS } from "@shepherdjerred/test-engine/db.ts";
import { sumCoverageTotals } from "./repository-coverage.ts";
import {
  normalizeEvalCaseFields,
  normalizeEvalMetricFields,
  normalizeEvalRunFields,
} from "./repository-evals.ts";
import {
  ARRAY_CHUNK_SIZE,
  chunkItems,
  compareCodeUnits,
  syncTestCases,
  testCaseKey,
} from "./repository-prisma-test-cases.ts";
import {
  keepReplacedTotals,
  lockRunSummaryState,
  summariseRun,
} from "./repository-prisma-summaries.ts";
import {
  deriveCoverageScope,
  deriveTestClass,
  deriveTrigger,
} from "@shepherdjerred/test-engine/shared/classification.ts";
import type {
  IngestEvalPayload,
  IngestEvalResult,
  IngestRunPayload,
  IngestRunResult,
  IngestTestCase,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

/**
 * Stores a run's results in test order, so index writes don't jump around.
 * PostgreSQL makes the ids: `uuidv7()` matches the schema's `uuid(7)`.
 */
async function insertChunkedExecutions(
  tx: Prisma.TransactionClient,
  input: {
    readonly runId: string;
    readonly testCases: readonly IngestTestCase[];
    readonly caseIdByKey: ReadonlyMap<string, string>;
    readonly startedAt: Date;
  },
): Promise<void> {
  const executions = input.testCases
    .map((testCase) => {
      const key = testCaseKey(testCase);
      const testCaseId = input.caseIdByKey.get(key);
      if (testCaseId === undefined) {
        throw new Error(`Missing testCaseId for ${key}`);
      }
      return { testCaseId, testCase };
    })
    .sort((left, right) => compareCodeUnits(left.testCaseId, right.testCaseId));

  for (const chunk of chunkItems(executions, ARRAY_CHUNK_SIZE)) {
    const testCases = chunk.map(({ testCase }) => testCase);
    await tx.$executeRaw(Prisma.sql`
      INSERT INTO test_executions (id, run_id, test_case_id, status,
        duration_ms, retries, failure_kind, failure_message, created_at)
      SELECT uuidv7()::text, ${input.runId}, v.test_case_id, v.status,
        v.duration_ms, v.retries, v.failure_kind, v.failure_message,
        ${input.startedAt}::timestamptz
      FROM UNNEST(
        ${chunk.map(({ testCaseId }) => testCaseId)}::text[],
        ${testCases.map((tc) => tc.status)}::text[],
        ${testCases.map((tc) => tc.durationMs)}::int[],
        ${testCases.map((tc) => tc.retries)}::int[],
        ${testCases.map((tc) => tc.failureKind ?? null)}::text[],
        ${testCases.map((tc) => tc.failureMessage ?? null)}::text[]
      ) AS v(test_case_id, status, duration_ms, retries, failure_kind,
        failure_message)
    `);
  }
}

export async function ingestRunInPrisma(
  prisma: PrismaClient,
  payload: IngestRunPayload,
  now: Date,
): Promise<IngestRunResult> {
  const startedAt = new Date(payload.startedAt);
  const testClass = payload.testClass ?? deriveTestClass(payload.workflow);
  const trigger =
    payload.trigger ??
    deriveTrigger(payload.workflow, payload.event, payload.branch);
  const coverageScope =
    payload.coverageScope ?? deriveCoverageScope(payload.workflow);
  const runKey = {
    pipelineNumber: payload.pipelineNumber,
    workflow: payload.workflow,
  };
  const runFields = {
    testClass,
    trigger,
    commitSha: payload.commitSha,
    branch: payload.branch,
    event: payload.event,
    prNumber: payload.prNumber ?? null,
    status: payload.status,
    durationMs: payload.durationMs,
    startedAt,
    s3Prefix: payload.s3Prefix ?? null,
    ingestedAt: now,
  };

  // Sync idempotent test_cases rows before opening the interactive transaction
  // so test_runs/test_executions transactions hold connections and locks briefly.
  const caseIdByKey = await syncTestCases(prisma, payload.testCases, startedAt);

  return prisma.$transaction(async (tx) => {
    const [inserted] = await tx.testRun.createManyAndReturn({
      data: { ...runKey, ...runFields },
      skipDuplicates: true,
      select: { id: true },
    });
    // This locks the existing row until its replacement data commits.
    const previous =
      inserted === undefined
        ? await lockRunSummaryState(tx, runKey)
        : undefined;
    const run =
      inserted ??
      (await tx.testRun.update({
        where: { pipelineNumber_workflow: runKey },
        data: runFields,
        select: { id: true },
      }));

    if (previous === "current") {
      await keepReplacedTotals(tx, run.id);
    }
    await tx.testExecution.deleteMany({ where: { runId: run.id } });
    await insertChunkedExecutions(tx, {
      runId: run.id,
      testCases: payload.testCases,
      caseIdByKey,
      startedAt,
    });

    let coverageWorkspacesIngested = 0;
    if (payload.coverage !== undefined) {
      await tx.coverageRun.deleteMany({ where: { runId: run.id } });
      if (payload.coverage.length > 0) {
        const totals = sumCoverageTotals(payload.coverage);
        await tx.coverageRun.create({
          data: {
            runId: run.id,
            scope: coverageScope,
            ...totals,
            createdAt: startedAt,
            workspaces: {
              create: payload.coverage.map((item) => ({
                workspace: item.workspace,
                format: item.format,
                linesTotal: item.linesTotal,
                linesCovered: item.linesCovered,
                functionsTotal: item.functionsTotal,
                functionsCovered: item.functionsCovered,
                branchesTotal: item.branchesTotal,
                branchesCovered: item.branchesCovered,
                s3Key: item.s3Key ?? null,
              })),
            },
          },
        });
        coverageWorkspacesIngested = payload.coverage.length;
      }
    }

    // Last, because it locks daily rows that other uploads need too.
    await summariseRun(tx, run.id, previous);

    return {
      runId: run.id,
      created: inserted !== undefined,
      testCasesIngested: payload.testCases.length,
      coverageWorkspacesIngested,
    };
  }, TRANSACTION_OPTIONS);
}

export async function ingestEvalInPrisma(
  prisma: PrismaClient,
  payload: IngestEvalPayload,
  now: Date,
): Promise<IngestEvalResult> {
  const created = await prisma.evalRun.create({
    data: {
      ...normalizeEvalRunFields(payload, now),
      metrics: {
        create: payload.metrics.map((metric) =>
          normalizeEvalMetricFields(metric),
        ),
      },
      cases: {
        create: payload.cases.map((item) => normalizeEvalCaseFields(item)),
      },
    },
    select: { id: true },
  });

  return {
    evalRunId: created.id,
    metricsIngested: payload.metrics.length,
    casesIngested: payload.cases.length,
  };
}
