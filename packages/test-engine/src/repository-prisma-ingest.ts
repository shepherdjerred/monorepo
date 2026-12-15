import type { Prisma, PrismaClient } from "#generated/prisma/client.ts";
import { sumCoverageTotals } from "./repository-coverage.ts";
import {
  normalizeEvalCaseFields,
  normalizeEvalMetricFields,
  normalizeEvalRunFields,
} from "./repository-evals.ts";
import {
  deriveCoverageScope,
  deriveTestClass,
  deriveTrigger,
} from "./shared/classification.ts";
import type {
  IngestEvalPayload,
  IngestEvalResult,
  IngestRunPayload,
  IngestRunResult,
  IngestTestCase,
} from "./shared/ingest-schema.ts";

const INGEST_CHUNK_SIZE = 1000;

function chunkItems<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function testCaseKey(tc: {
  readonly workspace: string;
  readonly suiteName: string;
  readonly caseName: string;
}): string {
  return `${tc.workspace}\0${tc.suiteName}\0${tc.caseName}`;
}

async function syncChunkedTestCases(
  tx: Prisma.TransactionClient,
  testCases: readonly IngestTestCase[],
  startedAt: Date,
): Promise<Map<string, string>> {
  const uniqueCases = new Map<string, IngestTestCase>();
  for (const tc of testCases) {
    const key = testCaseKey(tc);
    if (!uniqueCases.has(key)) {
      uniqueCases.set(key, tc);
    }
  }

  const caseIdByKey = new Map<string, string>();
  if (uniqueCases.size === 0) {
    return caseIdByKey;
  }

  const uniqueValues = [...uniqueCases.values()];
  for (const chunk of chunkItems(uniqueValues, INGEST_CHUNK_SIZE)) {
    await tx.testCase.createMany({
      data: chunk.map((tc) => ({
        workspace: tc.workspace,
        suiteName: tc.suiteName,
        caseName: tc.caseName,
        filePath: tc.filePath ?? null,
        runner: tc.runner,
        firstSeenAt: startedAt,
        lastSeenAt: startedAt,
      })),
      skipDuplicates: true,
    });
  }

  const workspaces = [...new Set(uniqueValues.map((tc) => tc.workspace))];
  for (const workspace of workspaces) {
    const existingCases = await tx.testCase.findMany({
      where: { workspace },
      select: {
        id: true,
        workspace: true,
        suiteName: true,
        caseName: true,
      },
    });
    for (const row of existingCases) {
      const key = testCaseKey(row);
      if (uniqueCases.has(key)) {
        caseIdByKey.set(key, row.id);
      }
    }
  }

  const matchedIds = [...caseIdByKey.values()];
  for (const chunk of chunkItems(matchedIds, INGEST_CHUNK_SIZE)) {
    await tx.testCase.updateMany({
      where: { id: { in: chunk } },
      data: { lastSeenAt: startedAt },
    });
  }

  return caseIdByKey;
}

async function insertChunkedExecutions(
  tx: Prisma.TransactionClient,
  input: {
    readonly runId: string;
    readonly testCases: readonly IngestTestCase[];
    readonly caseIdByKey: ReadonlyMap<string, string>;
    readonly startedAt: Date;
  },
): Promise<void> {
  for (const chunk of chunkItems(input.testCases, INGEST_CHUNK_SIZE)) {
    await tx.testExecution.createMany({
      data: chunk.map((tc) => {
        const key = testCaseKey(tc);
        const testCaseId = input.caseIdByKey.get(key);
        if (testCaseId === undefined) {
          throw new Error(`Missing testCaseId for ${key}`);
        }
        return {
          runId: input.runId,
          testCaseId,
          status: tc.status,
          durationMs: tc.durationMs,
          retries: tc.retries,
          failureKind: tc.failureKind ?? null,
          failureMessage: tc.failureMessage ?? null,
          createdAt: input.startedAt,
        };
      }),
    });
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

  return prisma.$transaction(
    async (tx) => {
      const existing = await tx.testRun.findUnique({
        where: {
          pipelineNumber_workflow: {
            pipelineNumber: payload.pipelineNumber,
            workflow: payload.workflow,
          },
        },
        select: { id: true },
      });

      const run = await tx.testRun.upsert({
        where: {
          pipelineNumber_workflow: {
            pipelineNumber: payload.pipelineNumber,
            workflow: payload.workflow,
          },
        },
        create: {
          pipelineNumber: payload.pipelineNumber,
          workflow: payload.workflow,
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
        },
        update: {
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
        },
      });

      await tx.testExecution.deleteMany({ where: { runId: run.id } });
      const caseIdByKey = await syncChunkedTestCases(
        tx,
        payload.testCases,
        startedAt,
      );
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

      return {
        runId: run.id,
        created: existing === null,
        testCasesIngested: payload.testCases.length,
        coverageWorkspacesIngested,
      };
    },
    { timeout: 60_000, maxWait: 10_000 },
  );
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
