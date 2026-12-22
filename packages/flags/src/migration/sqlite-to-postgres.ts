/**
 * Moves Flags' data from its SQLite file into PostgreSQL. The copy runs in one
 * PostgreSQL transaction from one SQLite read snapshot and replaces whatever
 * PostgreSQL held, so rehearsals can repeat until the cutover marker is
 * written. `verify-sqlite-import.ts` then proves row and read-path parity.
 */
import { Database } from "bun:sqlite";
import { chmod, copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PrismaClient } from "#generated/prisma/client.ts";
import type {
  FlagAuditAction,
  FlagsActor,
} from "@shepherdjerred/flags/audit.ts";
import { migrations, userVersion } from "@shepherdjerred/flags/migrations.ts";
import { FlagStore } from "@shepherdjerred/flags/store.ts";

/** Written into `store_meta` once the cutover import verifies; PostgreSQL is then primary. */
export const STORAGE_CUTOVER_KEY = "storage_cutover";

const AUDIT_BATCH = 500;
const COPY_TRANSACTION = { maxWait: 60_000, timeout: 10 * 60_000 } as const;

export type FlagsTable = "deployment" | "flag" | "flag_audit" | "store_meta";

export const FLAGS_TABLES: readonly FlagsTable[] = [
  "deployment",
  "flag",
  "flag_audit",
  "store_meta",
];

export type TableCounts = Readonly<Record<FlagsTable, number>>;

/** A read-only SQLite connection pinned to one snapshot of the staged file. */
export type SqliteSnapshot = {
  readonly db: Database;
  /** The SQLite store's own read paths over the same snapshot. */
  readonly store: FlagStore;
  readonly release: () => Promise<void>;
};

type SqliteDeploymentRow = { readonly id: string; readonly revision: number };
type SqliteFlagRow = {
  readonly deployment_id: string;
  readonly key: string;
  readonly body: string;
};
type SqliteAuditRow = {
  readonly id: number;
  readonly at: number;
  readonly deployment_id: string;
  readonly key: string;
  readonly action: string;
  readonly actor_kind: string;
  readonly actor_id: string;
  readonly revision_after: number;
  readonly before_body: string | null;
  readonly after_body: string | null;
};
type SqliteMetaRow = { readonly name: string; readonly value: string };

function parseAuditAction(value: string): FlagAuditAction {
  if (value === "create" || value === "update" || value === "retire") {
    return value;
  }
  throw new Error(`unexpected SQLite flag_audit.action: ${value}`);
}

function parseActorKind(value: string): FlagsActor["kind"] {
  if (value === "human" || value === "machine" || value === "system") {
    return value;
  }
  throw new Error(`unexpected SQLite flag_audit.actor_kind: ${value}`);
}

/**
 * Copies the SQLite file (plus sibling `-wal` / `-shm` when present) into a
 * private temporary directory before opening it, so the source PVC can stay
 * mounted `readOnly: true` even when the database uses WAL mode.
 */
async function stageSqliteFile(sourcePath: string): Promise<{
  readonly stageDir: string;
  readonly stagedPath: string;
}> {
  if (!(await Bun.file(sourcePath).exists())) {
    throw new Error(`SQLite source file does not exist: ${sourcePath}`);
  }
  const stageDir = await mkdtemp(path.join(tmpdir(), "flags-sqlite-import-"));
  try {
    const baseName = path.basename(sourcePath);
    const stagedPath = path.join(stageDir, baseName);
    await copyFile(sourcePath, stagedPath);
    await chmod(stagedPath, 0o600);
    for (const suffix of ["-wal", "-shm"] as const) {
      const sibling = `${sourcePath}${suffix}`;
      if (await Bun.file(sibling).exists()) {
        const dest = `${stagedPath}${suffix}`;
        await copyFile(sibling, dest);
        await chmod(dest, 0o600);
      }
    }
    return { stageDir, stagedPath };
  } catch (error) {
    await rm(stageDir, { recursive: true, force: true });
    throw error;
  }
}

export async function openSqliteSnapshot(
  sourcePath: string,
): Promise<SqliteSnapshot> {
  const { stageDir, stagedPath } = await stageSqliteFile(sourcePath);
  let db: Database | undefined;
  try {
    // If an uncheckpointed WAL accompanied the file, checkpoint it on our
    // disposable staged copy so read-only queries see every committed row.
    if (await Bun.file(`${stagedPath}-wal`).exists()) {
      const recovery = new Database(stagedPath);
      try {
        recovery.run("PRAGMA wal_checkpoint(TRUNCATE)");
      } finally {
        recovery.close();
      }
    }
    db = new Database(stagedPath, { readonly: true });
    const version = userVersion(db);
    if (version !== migrations.length) {
      throw new Error(
        `SQLite schema version is ${String(version)}, expected ${String(migrations.length)}`,
      );
    }
    db.run("BEGIN");
    // The first read fixes the snapshot every later read sees.
    db.query("SELECT COUNT(*) FROM store_meta").get();
    const opened = db;
    return {
      db: opened,
      store: FlagStore.fromDatabase(opened),
      release: async () => {
        try {
          opened.run("ROLLBACK");
        } finally {
          opened.close();
          await rm(stageDir, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    db?.close();
    await rm(stageDir, { recursive: true, force: true });
    throw error;
  }
}

export function countSqliteRows(db: Database): TableCounts {
  const count = (table: FlagsTable): number =>
    db
      .query<{ readonly n: number }, []>(
        table === "store_meta"
          ? `SELECT COUNT(*) AS n FROM store_meta WHERE name <> '${STORAGE_CUTOVER_KEY}'`
          : `SELECT COUNT(*) AS n FROM ${table}`,
      )
      .get()?.n ?? 0;
  return {
    deployment: count("deployment"),
    flag: count("flag"),
    flag_audit: count("flag_audit"),
    store_meta: count("store_meta"),
  };
}

/** AUTOINCREMENT high-water mark so PostgreSQL never reuses a deleted audit ID. */
function sqliteSequence(db: Database, table: string): number {
  const exists = db
    .query<{ readonly n: number }, []>(
      "SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'sqlite_sequence'",
    )
    .get();
  return (exists?.n ?? 0) === 0
    ? 0
    : (db
        .query<{ readonly seq: number }, [string]>(
          "SELECT seq FROM sqlite_sequence WHERE name = ?",
        )
        .get(table)?.seq ?? 0);
}

type Tx = Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0];

async function copyAuditRows(db: Database, tx: Tx): Promise<number> {
  const page = db.query<SqliteAuditRow, [number, number]>(
    "SELECT id, at, deployment_id, key, action, actor_kind, actor_id, revision_after, before_body, after_body FROM flag_audit WHERE id > ? ORDER BY id LIMIT ?",
  );
  let copied = 0;
  let after = 0;
  for (;;) {
    const rows = page.all(after, AUDIT_BATCH);
    const last = rows.at(-1);
    if (last === undefined) {
      return copied;
    }
    await tx.flagAudit.createMany({
      data: rows.map((row) => ({
        id: row.id,
        at: BigInt(row.at),
        deploymentId: row.deployment_id,
        key: row.key,
        action: parseAuditAction(row.action),
        actorKind: parseActorKind(row.actor_kind),
        actorId: row.actor_id,
        revisionAfter: row.revision_after,
        beforeBody: row.before_body,
        afterBody: row.after_body,
      })),
    });
    copied += rows.length;
    after = last.id;
  }
}

/**
 * Replaces every Flags row in PostgreSQL with the snapshot's rows, preserving
 * audit IDs and sequence high-water marks, and returns per-table row counts.
 */
export async function copySqliteToPostgres(
  snapshot: SqliteSnapshot,
  prisma: PrismaClient,
): Promise<TableCounts> {
  const { db } = snapshot;
  return await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      "TRUNCATE flag_audit, flag, deployment, store_meta RESTART IDENTITY CASCADE",
    );
    // bounded-small-table: deployment catalog holds a handful of environment rows (<20)
    const deployments = db
      .query<SqliteDeploymentRow, []>(
        "SELECT id, revision FROM deployment ORDER BY id",
      )
      .all();
    if (deployments.length > 0) {
      await tx.deployment.createMany({ data: deployments });
    }
    // bounded-small-table: feature flag definitions are a small static config catalog (<500 rows)
    const flags = db
      .query<SqliteFlagRow, []>(
        "SELECT deployment_id, key, body FROM flag ORDER BY deployment_id, key",
      )
      .all();
    if (flags.length > 0) {
      await tx.flag.createMany({
        data: flags.map((row) => ({
          deploymentId: row.deployment_id,
          key: row.key,
          body: row.body,
        })),
      });
    }
    const auditCopied = await copyAuditRows(db, tx);
    // bounded-small-table: store_meta holds a handful of key-value metadata rows (<20)
    const meta = db
      .query<SqliteMetaRow, [string]>(
        "SELECT name, value FROM store_meta WHERE name <> ? ORDER BY name",
      )
      .all(STORAGE_CUTOVER_KEY);
    if (meta.length > 0) {
      await tx.storeMeta.createMany({ data: meta });
    }
    const highWater = sqliteSequence(db, "flag_audit");
    await tx.$executeRawUnsafe(
      `SELECT setval(pg_get_serial_sequence('flag_audit', 'id'), GREATEST(COALESCE((SELECT MAX(id) FROM flag_audit), 0), $1::int, 1), GREATEST(COALESCE((SELECT MAX(id) FROM flag_audit), 0), $1::int) > 0)`,
      highWater,
    );
    const counts = countSqliteRows(db);
    if (counts.flag_audit !== auditCopied) {
      throw new Error(
        `Copied ${String(auditCopied)} flag_audit rows but the snapshot holds ${String(counts.flag_audit)}`,
      );
    }
    return counts;
  }, COPY_TRANSACTION);
}

export async function readCutoverMarker(
  prisma: PrismaClient,
): Promise<string | undefined> {
  const row = await prisma.storeMeta.findUnique({
    where: { name: STORAGE_CUTOVER_KEY },
  });
  return row?.value;
}

export async function writeCutoverMarker(
  prisma: PrismaClient,
  value: string,
): Promise<void> {
  await prisma.storeMeta.create({
    data: { name: STORAGE_CUTOVER_KEY, value },
  });
}
