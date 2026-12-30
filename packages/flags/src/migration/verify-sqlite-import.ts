/**
 * The cutover gates for the SQLite to PostgreSQL move, all against one SQLite
 * snapshot:
 *
 * 1. every table has identical row counts and column-by-column contents;
 * 2. every application read path (deployments list, revisions, documents,
 *    flags, evaluation, audit history/createdAt/lastChange/archive, metadata
 *    and archive views) returns identical results from both stores.
 *
 * Mismatches name only check identifiers and row keys, never flag values.
 */
import type { Database } from "bun:sqlite";
import { Prisma, type PrismaClient } from "#generated/prisma/client.ts";
import {
  archiveView,
  metadataView,
} from "@shepherdjerred/flags/audit-views.ts";
import type { FlagsRepository } from "@shepherdjerred/flags/repository.ts";
import {
  countSqliteRows,
  FLAGS_TABLES,
  STORAGE_CUTOVER_KEY,
  type FlagsTable,
  type SqliteSnapshot,
} from "./sqlite-to-postgres.ts";

export type TableReport = {
  readonly table: FlagsTable;
  readonly sqlite: number;
  readonly postgres: number;
  readonly rowsEqual: boolean;
  readonly differingKeys: readonly string[];
};

export type VerificationReport = {
  readonly ok: boolean;
  readonly tables: readonly TableReport[];
  readonly readPaths: {
    readonly checks: number;
    readonly mismatches: readonly string[];
  };
};

type TableSpec = {
  readonly table: FlagsTable;
  readonly sqliteOrder: string;
  readonly pgOrder: string;
  readonly keyOf: (row: Row) => string;
  readonly columns: readonly string[];
  readonly enumColumns: readonly string[];
};

type Row = Record<string, unknown>;

const TABLE_SPECS: readonly TableSpec[] = [
  {
    table: "deployment",
    sqliteOrder: "id",
    pgOrder: 'id COLLATE "C"',
    keyOf: (row) => String(row["id"]),
    columns: ["id", "revision"],
    enumColumns: [],
  },
  {
    table: "flag",
    sqliteOrder: "deployment_id, key",
    pgOrder: 'deployment_id COLLATE "C", key COLLATE "C"',
    keyOf: (row) => `${String(row["deployment_id"])}:${String(row["key"])}`,
    columns: ["deployment_id", "key", "body"],
    enumColumns: [],
  },
  {
    table: "flag_audit",
    sqliteOrder: "id",
    pgOrder: "id",
    keyOf: (row) => String(row["id"]),
    columns: [
      "id",
      "at",
      "deployment_id",
      "key",
      "action",
      "actor_kind",
      "actor_id",
      "revision_after",
      "before_body",
      "after_body",
    ],
    enumColumns: ["action", "actor_kind"],
  },
  {
    table: "store_meta",
    sqliteOrder: "name",
    pgOrder: 'name COLLATE "C"',
    keyOf: (row) => String(row["name"]),
    columns: ["name", "value"],
    enumColumns: [],
  },
];

const ROW_BATCH = 500;

function canonical(row: Row, spec: TableSpec): string {
  return JSON.stringify(
    spec.columns.map((column) => {
      const value = row[column];
      return typeof value === "bigint" ? Number(value) : value;
    }),
  );
}

async function countPostgresTable(
  prisma: PrismaClient,
  table: FlagsTable,
): Promise<number> {
  const tableRef = Prisma.raw(table);
  const rows =
    table === "store_meta"
      ? await prisma.$queryRaw<
          { readonly n: number }[]
        >`SELECT COUNT(*)::int AS n FROM ${tableRef} WHERE name <> ${STORAGE_CUTOVER_KEY}`
      : await prisma.$queryRaw<
          { readonly n: number }[]
        >`SELECT COUNT(*)::int AS n FROM ${tableRef}`;
  return rows[0]?.n ?? 0;
}

async function queryPostgresBatch(
  prisma: PrismaClient,
  spec: TableSpec,
  pgColumns: string,
  offset: number,
): Promise<Row[]> {
  const pgCols = Prisma.raw(pgColumns);
  const pgTable = Prisma.raw(spec.table);
  const pgOrder = Prisma.raw(spec.pgOrder);
  return spec.table === "store_meta"
    ? await prisma.$queryRaw<
        Row[]
      >`SELECT ${pgCols} FROM ${pgTable} WHERE name <> ${STORAGE_CUTOVER_KEY} ORDER BY ${pgOrder} LIMIT ${ROW_BATCH} OFFSET ${offset}`
    : await prisma.$queryRaw<
        Row[]
      >`SELECT ${pgCols} FROM ${pgTable} ORDER BY ${pgOrder} LIMIT ${ROW_BATCH} OFFSET ${offset}`;
}

async function diffTable(
  sqlite: Database,
  prisma: PrismaClient,
  spec: TableSpec,
): Promise<readonly string[]> {
  const sqliteColumns = spec.columns.join(", ");
  const pgColumns = spec.columns
    .map((column) =>
      spec.enumColumns.includes(column)
        ? `${column}::text AS ${column}`
        : column,
    )
    .join(", ");
  const where =
    spec.table === "store_meta" ? `WHERE name <> '${STORAGE_CUTOVER_KEY}'` : "";
  const differing: string[] = [];
  for (let offset = 0; ; offset += ROW_BATCH) {
    const left = sqlite
      .query<Row, [number, number]>(
        `SELECT ${sqliteColumns} FROM ${spec.table} ${where} ORDER BY ${spec.sqliteOrder} LIMIT ? OFFSET ?`,
      )
      .all(ROW_BATCH, offset);
    const right = await queryPostgresBatch(prisma, spec, pgColumns, offset);
    if (left.length === 0 && right.length === 0) {
      return differing;
    }
    const maxLen = Math.max(left.length, right.length);
    for (let index = 0; index < maxLen; index += 1) {
      const a = left[index];
      const b = right[index];
      if (
        a === undefined ||
        b === undefined ||
        canonical(a, spec) !== canonical(b, spec)
      ) {
        const sample = a ?? b;
        differing.push(
          sample === undefined
            ? `offset:${String(offset + index)}`
            : spec.keyOf(sample),
        );
      }
    }
  }
}

async function compareTables(
  snapshot: SqliteSnapshot,
  prisma: PrismaClient,
): Promise<readonly TableReport[]> {
  const sqliteCounts = countSqliteRows(snapshot.db);
  const reports: TableReport[] = [];
  for (const table of FLAGS_TABLES) {
    const spec = TABLE_SPECS.find((entry) => entry.table === table);
    if (spec === undefined) {
      throw new Error(`Missing table spec for ${table}`);
    }
    const postgres = await countPostgresTable(prisma, table);
    const differingKeys = await diffTable(snapshot.db, prisma, spec);
    const sqlite = sqliteCounts[table];
    reports.push({
      table,
      sqlite,
      postgres,
      rowsEqual: sqlite === postgres && differingKeys.length === 0,
      differingKeys,
    });
  }
  return reports;
}

type ReadPathCheck = {
  readonly name: string;
  readonly run: (store: FlagsRepository) => Promise<unknown>;
};

async function allHistoryEntries(
  store: FlagsRepository,
  deploymentId: string,
  key: string,
) {
  const entries = [];
  let before: number | undefined;
  for (;;) {
    const page = await store.audit.history(deploymentId, key, {
      before,
      limit: 100,
    });
    entries.push(...page.entries);
    if (page.nextBefore === null) return entries;
    before = page.nextBefore;
  }
}

function readPathChecks(snapshot: SqliteSnapshot): readonly ReadPathCheck[] {
  const checks: ReadPathCheck[] = [
    { name: "list", run: (store) => store.list() },
    { name: "audit.startedAt", run: (store) => store.audit.startedAt() },
    { name: "audit.archive", run: (store) => store.audit.archive() },
    { name: "archiveView", run: (store) => archiveView(store) },
  ];

  // bounded-small-table: deployment catalog holds a handful of environment rows (<20)
  const deployments = snapshot.db
    .query<{ readonly id: string }, []>("SELECT id FROM deployment ORDER BY id")
    .all();
  for (const { id } of deployments) {
    checks.push(
      { name: `revision:${id}`, run: (store) => store.revision(id) },
      { name: `document:${id}`, run: (store) => store.document(id) },
      {
        name: `metadataView:${id}`,
        run: async (store) => {
          const doc = await store.document(id);
          return doc === undefined ? undefined : metadataView(store, doc);
        },
      },
    );
  }

  // bounded-small-table: feature flag definitions are a small static config catalog (<500 rows)
  const liveFlags = snapshot.db
    .query<{ readonly deployment_id: string; readonly key: string }, []>(
      "SELECT deployment_id, key FROM flag ORDER BY deployment_id, key",
    )
    .all();
  for (const { deployment_id: deploymentId, key } of liveFlags) {
    checks.push(
      {
        name: `flag:${deploymentId}:${key}`,
        run: (store) => store.flag(deploymentId, key),
      },
      {
        name: `evaluate:${deploymentId}:${key}`,
        run: (store) => store.evaluate(deploymentId, key, {}),
      },
    );
  }

  // bounded-small-table: distinct audited flag keys are bounded by the static flag catalog
  const auditKeys = snapshot.db
    .query<{ readonly deployment_id: string; readonly key: string }, []>(
      "SELECT DISTINCT deployment_id, key FROM flag_audit ORDER BY deployment_id, key",
    )
    .all();
  for (const { deployment_id: deploymentId, key } of auditKeys) {
    checks.push(
      {
        name: `audit.createdAt:${deploymentId}:${key}`,
        run: (store) => store.audit.createdAt(deploymentId, key),
      },
      {
        name: `audit.lastChange:${deploymentId}:${key}`,
        run: (store) => store.audit.lastChange(deploymentId, key),
      },
      {
        name: `audit.history:${deploymentId}:${key}`,
        run: (store) => allHistoryEntries(store, deploymentId, key),
      },
    );
  }

  return checks;
}

async function compareReadPaths(
  sqlite: FlagsRepository,
  postgres: FlagsRepository,
  checks: readonly ReadPathCheck[],
): Promise<VerificationReport["readPaths"]> {
  const mismatches: string[] = [];
  for (const check of checks) {
    const [left, right] = await Promise.all([
      check.run(sqlite),
      check.run(postgres),
    ]);
    if (!Bun.deepEquals(left, right, true)) {
      mismatches.push(check.name);
    }
  }
  return { checks: checks.length, mismatches };
}

export async function verifySqliteImport(input: {
  readonly snapshot: SqliteSnapshot;
  readonly sqlite: FlagsRepository;
  readonly postgres: FlagsRepository;
  readonly prisma: PrismaClient;
}): Promise<VerificationReport> {
  const tables = await compareTables(input.snapshot, input.prisma);
  const readPaths = await compareReadPaths(
    input.sqlite,
    input.postgres,
    readPathChecks(input.snapshot),
  );
  return {
    ok:
      tables.every((table) => table.rowsEqual) &&
      readPaths.mismatches.length === 0,
    tables,
    readPaths,
  };
}
