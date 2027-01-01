import {
  Prisma,
  type PrismaClient,
  type TestCase,
} from "#generated/prisma/client.ts";
import type { IngestTestCase } from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

const INGEST_CHUNK_SIZE = 1000;
/** Array parameters cost one bind each, however many rows they carry. */
export const ARRAY_CHUNK_SIZE = 5000;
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

export function chunkItems<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

export function compareCodeUnits(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

export function testCaseKey(tc: {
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

export async function syncTestCases(
  db: RawSqlClient,
  testCases: readonly IngestTestCase[],
  startedAt: Date,
): Promise<Map<string, string>> {
  const sortedCases = deduplicateAndSortTestCases(testCases);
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
