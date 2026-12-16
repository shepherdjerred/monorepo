/**
 * Copies Mail's SQLite database into PostgreSQL and verifies row-count,
 * SHA-256 raw-byte, and read-path parity.
 *
 *   DATABASE_URL=... bun src/migration/import-sqlite.ts --from <mail.sqlite> [--cutover]
 *
 * Without `--cutover` this runs as a repeatable rehearsal and refuses to run
 * once PostgreSQL holds the cutover marker. With `--cutover` it runs against
 * the quiescent SQLite volume and, once every verification gate passes, writes
 * the `storage_cutover` marker into `meta`; subsequent `--cutover` invocations
 * exit 0 immediately without touching SQLite or overwriting PostgreSQL.
 */
import { parseArgs } from "node:util";
import { PostgresMailStore } from "@shepherdjerred/mail/server/postgres/store.ts";
import { createMailPrismaClient } from "@shepherdjerred/mail/server/postgres/sql.ts";
import {
  copyMailSqliteToPostgres,
  openMailSqliteSnapshot,
  readMailCutoverMarker,
  writeMailCutoverMarker,
} from "./sqlite-to-postgres.ts";
import {
  verifyMailSqliteImport,
  type MailVerificationReport,
} from "./verify-sqlite-import.ts";

export type MailImportOutcome =
  | { readonly status: "already-cut-over"; readonly marker: string }
  | { readonly status: "refused"; readonly reason: string }
  | {
      readonly status: "verified" | "cut-over" | "failed";
      readonly report: MailVerificationReport;
    };

export async function importMailSqliteIntoPostgres(options: {
  readonly from: string;
  readonly databaseUrl: string;
  readonly cutover: boolean;
  readonly now?: () => Date;
}): Promise<MailImportOutcome> {
  const prisma = createMailPrismaClient(options.databaseUrl);
  try {
    const marker = await readMailCutoverMarker(prisma);
    if (marker !== undefined) {
      return options.cutover
        ? { status: "already-cut-over", marker }
        : {
            status: "refused",
            reason:
              "PostgreSQL is already primary; a rehearsal would overwrite it",
          };
    }

    const snapshot = await openMailSqliteSnapshot(options.from);
    try {
      const counts = await copyMailSqliteToPostgres(snapshot, prisma);
      const postgres = await PostgresMailStore.fromClient(prisma, {
        runStartupHousekeeping: false,
      });
      const report = await verifyMailSqliteImport({
        snapshot,
        sqlite: snapshot.store,
        postgres,
        prisma,
      });
      if (!report.ok) {
        return { status: "failed", report };
      }
      if (!options.cutover) {
        return { status: "verified", report };
      }
      await writeMailCutoverMarker(
        prisma,
        JSON.stringify({
          completedAt: (options.now ?? (() => new Date()))().toISOString(),
          rows: counts,
          rawMimeSha256: report.rawMime.postgresSha256,
        }),
      );
      return { status: "cut-over", report };
    } finally {
      await snapshot.release();
    }
  } finally {
    await prisma.$disconnect();
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      from: { type: "string" },
      cutover: { type: "boolean", default: false },
    },
    strict: true,
  });
  const databaseUrl = Bun.env["DATABASE_URL"] ?? "";
  if (databaseUrl === "" || values.from === undefined) {
    throw new Error(
      "Usage: DATABASE_URL=... bun src/migration/import-sqlite.ts --from <mail.sqlite> [--cutover]",
    );
  }
  const outcome = await importMailSqliteIntoPostgres({
    from: values.from,
    databaseUrl,
    cutover: values.cutover,
  });
  process.stdout.write(`${JSON.stringify(outcome, null, 2)}\n`);
  if (outcome.status === "failed" || outcome.status === "refused") {
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  await main();
}
