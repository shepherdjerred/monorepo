import {
  Prisma,
  type PrismaClient,
  type TestCase,
} from "#generated/prisma/client.ts";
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

function prepareTestCaseUpserts(
  testCases: readonly IngestTestCase[],
  startedAt: Date,
): Prisma.Sql[] {
  const uniqueCases = new Map<string, IngestTestCase>();
  for (const tc of testCases) {
    const key = testCaseKey(tc);
    if (!uniqueCases.has(key)) {
      uniqueCases.set(key, tc);
    }
  }

  // Concurrent runs lock overlapping case rows in the same key order. Keep
  // the original metadata and return the affected IDs without scanning all
  // historical cases in each workspace.
  const sortedCases = [...uniqueCases.entries()].sort(([left], [right]) => {
    if (left === right) return 0;
    return left < right ? -1 : 1;
  });
  const values = sortedCases.map(([, tc]) => {
    return Prisma.sql`(${crypto.randomUUID()}, ${tc.workspace}, ${tc.suiteName}, ${tc.caseName},
      ${tc.filePath ?? null}, ${tc.runner}, ${startedAt}, ${startedAt})`;
  });
  return chunkItems(values, INGEST_CHUNK_SIZE).map(
    (chunk) => Prisma.sql`
    INSERT INTO test_cases (id, workspace, suite_name, case_name, file_path, runner,
      first_seen_at, last_seen_at)
    VALUES ${Prisma.join(chunk)}
    ON CONFLICT (workspace, suite_name, case_name) DO UPDATE
      SET last_seen_at = EXCLUDED.last_seen_at
    RETURNING id, workspace, suite_name AS "suiteName", case_name AS "caseName"
  `,
  );
}

async function syncTestCases(
  tx: Prisma.TransactionClient,
  queries: readonly Prisma.Sql[],
): Promise<Map<string, string>> {
  const caseIdByKey = new Map<string, string>();
  for (const query of queries) {
    const rows =
      await tx.$queryRaw<
        Pick<TestCase, "id" | "workspace" | "suiteName" | "caseName">[]
      >(query);
    for (const row of rows) caseIdByKey.set(testCaseKey(row), row.id);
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
  const caseUpserts = prepareTestCaseUpserts(payload.testCases, startedAt);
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

  return prisma.$transaction(
    async (tx) => {
      const [inserted] = await tx.testRun.createManyAndReturn({
        data: { ...runKey, ...runFields },
        skipDuplicates: true,
        select: { id: true },
      });
      // Updating the existing row locks it until its replacement data commits.
      const run =
        inserted ??
        (await tx.testRun.update({
          where: { pipelineNumber_workflow: runKey },
          data: runFields,
          select: { id: true },
        }));

      await tx.testExecution.deleteMany({ where: { runId: run.id } });
      const caseIdByKey = await syncTestCases(tx, caseUpserts);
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
        created: inserted !== undefined,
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
