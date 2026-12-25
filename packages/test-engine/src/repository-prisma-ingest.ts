import {
  Prisma,
  type PrismaClient,
  type TestCase,
} from "#generated/prisma/client.ts";
import { TRANSACTION_OPTIONS } from "./db.ts";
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
/** Array parameters cost one bind each, however many rows they carry. */
const ARRAY_CHUNK_SIZE = 5000;
const LAST_SEEN_REFRESH_INTERVAL_MS = 60 * 60 * 1000;

type KeyedTestCase = {
  readonly key: string;
  readonly testCase: IngestTestCase;
};

type TestCaseKeyRow = Pick<
  TestCase,
  "id" | "workspace" | "suiteName" | "caseName"
>;

type ExistingTestCaseRow = TestCaseKeyRow & {
  readonly lastSeenAt: Date | string;
};

function chunkItems<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function compareCodeUnits(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function testCaseKey(tc: {
  readonly workspace: string;
  readonly suiteName: string;
  readonly caseName: string;
}): string {
  return `${tc.workspace}\0${tc.suiteName}\0${tc.caseName}`;
}

function deduplicateAndSortTestCases(
  testCases: readonly IngestTestCase[],
): KeyedTestCase[] {
  const uniqueCases = new Map<string, IngestTestCase>();
  for (const tc of testCases) {
    const key = testCaseKey(tc);
    if (!uniqueCases.has(key)) {
      uniqueCases.set(key, tc);
    }
  }

  // Concurrent runs lock overlapping case rows in the same key order.
  return [...uniqueCases.entries()]
    .sort(([left], [right]) => compareCodeUnits(left, right))
    .map(([key, testCase]) => ({ key, testCase }));
}

function parseTimestampMs(value: Date | string): number {
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  if (Number.isNaN(ms)) {
    throw new TypeError("Invalid test_cases.last_seen_at timestamp");
  }
  return ms;
}

type RawSqlClient = Pick<PrismaClient, "$queryRaw" | "$executeRaw">;

async function selectExistingTestCases(
  db: RawSqlClient,
  cases: readonly KeyedTestCase[],
): Promise<ExistingTestCaseRow[]> {
  const existing: ExistingTestCaseRow[] = [];
  for (const chunk of chunkItems(cases, ARRAY_CHUNK_SIZE)) {
    const testCases = chunk.map(({ testCase }) => testCase);
    const rows = await db.$queryRaw<ExistingTestCaseRow[]>(Prisma.sql`
      SELECT
        tc.id,
        tc.workspace,
        tc.suite_name AS "suiteName",
        tc.case_name AS "caseName",
        tc.last_seen_at AS "lastSeenAt"
      FROM UNNEST(
        ${testCases.map((tc) => tc.workspace)}::text[],
        ${testCases.map((tc) => tc.suiteName)}::text[],
        ${testCases.map((tc) => tc.caseName)}::text[]
      ) AS v(workspace, suite_name, case_name)
      JOIN test_cases tc
        ON tc.workspace = v.workspace
        AND tc.suite_name = v.suite_name
        AND tc.case_name = v.case_name
    `);
    existing.push(...rows);
  }
  return existing;
}

async function insertMissingTestCases(
  db: RawSqlClient,
  cases: readonly KeyedTestCase[],
  startedAt: Date,
): Promise<TestCaseKeyRow[]> {
  const inserted: TestCaseKeyRow[] = [];
  for (const chunk of chunkItems(cases, INGEST_CHUNK_SIZE)) {
    const values = chunk.map(
      ({ testCase }) =>
        Prisma.sql`(${crypto.randomUUID()}, ${testCase.workspace}, ${testCase.suiteName}, ${testCase.caseName},
          ${testCase.filePath ?? null}, ${testCase.runner}, ${startedAt}, ${startedAt})`,
    );
    const rows = await db.$queryRaw<TestCaseKeyRow[]>(Prisma.sql`
      INSERT INTO test_cases (id, workspace, suite_name, case_name, file_path, runner,
        first_seen_at, last_seen_at)
      VALUES ${Prisma.join(values)}
      ON CONFLICT (workspace, suite_name, case_name) DO NOTHING
      RETURNING id, workspace, suite_name AS "suiteName", case_name AS "caseName"
    `);
    inserted.push(...rows);
  }
  return inserted;
}

async function refreshStaleLastSeenAt(
  db: RawSqlClient,
  input: {
    readonly staleIds: readonly string[];
    readonly startedAt: Date;
    readonly refreshThreshold: Date;
  },
): Promise<void> {
  if (input.staleIds.length === 0) {
    return;
  }

  // Lock and update stale rows in deterministic ID order so concurrent runs
  // never deadlock across chunks or physical heap scan orders.
  const orderedIds = [...input.staleIds].sort(compareCodeUnits);
  for (const idChunk of chunkItems(orderedIds, INGEST_CHUNK_SIZE)) {
    await db.$executeRaw(Prisma.sql`
      WITH locked AS (
        SELECT id
        FROM test_cases
        WHERE id IN (${Prisma.join(idChunk)})
          AND last_seen_at <= ${input.refreshThreshold}
        ORDER BY id COLLATE "C"
        FOR NO KEY UPDATE
      )
      UPDATE test_cases tc
      SET last_seen_at = GREATEST(tc.last_seen_at, ${input.startedAt})
      FROM locked
      WHERE tc.id = locked.id
        AND tc.last_seen_at <= ${input.refreshThreshold}
    `);
  }
}

function recordExistingTestCases(
  rows: readonly ExistingTestCaseRow[],
  state: {
    readonly refreshThresholdMs: number;
    readonly caseIdByKey: Map<string, string>;
    readonly staleIds: Set<string>;
  },
): void {
  for (const row of rows) {
    state.caseIdByKey.set(testCaseKey(row), row.id);
    if (parseTimestampMs(row.lastSeenAt) <= state.refreshThresholdMs) {
      state.staleIds.add(row.id);
    }
  }
}

async function syncTestCases(
  db: RawSqlClient,
  sortedCases: readonly KeyedTestCase[],
  startedAt: Date,
): Promise<Map<string, string>> {
  const caseIdByKey = new Map<string, string>();
  if (sortedCases.length === 0) {
    return caseIdByKey;
  }

  const refreshThresholdMs =
    startedAt.getTime() - LAST_SEEN_REFRESH_INTERVAL_MS;
  const refreshThreshold = new Date(refreshThresholdMs);
  const staleIds = new Set<string>();
  const state = { refreshThresholdMs, caseIdByKey, staleIds };

  const existingRows = await selectExistingTestCases(db, sortedCases);
  recordExistingTestCases(existingRows, state);

  const missingCases = sortedCases.filter(({ key }) => !caseIdByKey.has(key));
  if (missingCases.length > 0) {
    const insertedRows = await insertMissingTestCases(
      db,
      missingCases,
      startedAt,
    );
    for (const row of insertedRows) {
      caseIdByKey.set(testCaseKey(row), row.id);
    }

    const unresolvedCases = missingCases.filter(
      ({ key }) => !caseIdByKey.has(key),
    );
    if (unresolvedCases.length > 0) {
      const concurrentRows = await selectExistingTestCases(db, unresolvedCases);
      recordExistingTestCases(concurrentRows, state);
    }
  }

  await refreshStaleLastSeenAt(db, {
    staleIds: [...staleIds],
    startedAt,
    refreshThreshold,
  });
  return caseIdByKey;
}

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
  const sortedCases = deduplicateAndSortTestCases(payload.testCases);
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
  const caseIdByKey = await syncTestCases(prisma, sortedCases, startedAt);

  return prisma.$transaction(async (tx) => {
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
