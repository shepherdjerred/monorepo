#!/usr/bin/env bun
import { parseArgs } from "node:util";

import { createPrismaClient } from "#infrastructure/prisma-client";
import {
  cleanupStaleStagingDirs,
  emptyTableCounts,
  stageAndOpenSqlite,
  type HubTableCounts,
  type StagedSqliteHandle,
} from "#infrastructure/migration/sqlite-staging";
import {
  copySqliteToPostgres,
  readCutoverState,
  recordCutoverState,
} from "#infrastructure/migration/sqlite-to-postgres";
import {
  verifySqliteImportParity,
  type ParityVerificationReport,
} from "#infrastructure/migration/verify-sqlite-import";
import { systemClock } from "#shared/time";

export const DEFAULT_LEGACY_LEDGER_PATH = "/data/alert-dashboard.db";

export type HubCutoverOptions = {
  readonly databaseUrl: string;
  readonly ledgerPath: string;
  /** When true, runs copy + parity verification without writing the cutover marker. */
  readonly rehearsal?: boolean | undefined;
};

export type HubCutoverResult =
  | {
      readonly action: "skipped_already_completed";
      readonly status: string;
      readonly completedAtNs: string;
      readonly tableCounts: unknown;
    }
  | {
      readonly action: "empty_init";
      readonly recordedMarker: boolean;
      readonly tableCounts: HubTableCounts;
    }
  | {
      readonly action: "imported_and_verified";
      readonly recordedMarker: boolean;
      readonly ledgerSourcePath: string | null;
      readonly parity: ParityVerificationReport;
    };

/**
 * One-shot idempotent SQLite -> PostgreSQL cutover importer for Hub.
 *
 * 1. Exits early if PostgreSQL already holds the completed cutover marker,
 *    without touching the legacy SQLite volume.
 * 2. If the legacy SQLite file does not exist (fresh cluster), records an
 *    `empty_init` marker and exits cleanly.
 * 3. Stages the existing SQLite file (including `-wal`/`-shm`) to a private
 *    temp directory, checkpoints WAL on the disposable copy, copies all 14
 *    tables inside one PostgreSQL transaction, verifies exact counts +
 *    field-level spot checks + Hub read paths, and writes the cutover marker
 *    ONLY after every parity check passes.
 */
async function finishEmptyInit(
  prisma: ReturnType<typeof createPrismaClient>,
  rehearsal: boolean,
): Promise<HubCutoverResult> {
  const tableCounts = emptyTableCounts();
  if (!rehearsal) {
    await recordCutoverState(prisma, {
      status: "empty_init",
      completedAtNs: systemClock.now().epochNanoseconds,
      ledgerSourcePath: null,
      tracesSourcePath: null,
      tableCounts,
      parityVerified: true,
    });
  }
  return {
    action: "empty_init",
    recordedMarker: !rehearsal,
    tableCounts,
  };
}

async function finishVerifiedCutover(input: {
  readonly prisma: ReturnType<typeof createPrismaClient>;
  readonly rehearsal: boolean;
  readonly ledgerSourcePath: string | null;
  readonly parity: ParityVerificationReport;
}): Promise<HubCutoverResult> {
  if (!input.rehearsal) {
    await recordCutoverState(input.prisma, {
      status: "completed",
      completedAtNs: systemClock.now().epochNanoseconds,
      ledgerSourcePath: input.ledgerSourcePath,
      tracesSourcePath: null,
      tableCounts: input.parity.postgresCounts,
      parityVerified: true,
    });
  }
  return {
    action: "imported_and_verified",
    recordedMarker: !input.rehearsal,
    ledgerSourcePath: input.ledgerSourcePath,
    parity: input.parity,
  };
}

export async function runHubSqliteCutover(
  options: HubCutoverOptions,
): Promise<HubCutoverResult> {
  const rehearsal = options.rehearsal ?? false;
  const prisma = createPrismaClient(options.databaseUrl);
  let ledger: StagedSqliteHandle | null = null;

  try {
    const existing = await readCutoverState(prisma);
    if (!rehearsal && existing?.parityVerified === true) {
      return {
        action: "skipped_already_completed",
        status: existing.status,
        completedAtNs: String(existing.completedAtNs),
        tableCounts: existing.tableCounts,
      };
    }

    ledger = await stageAndOpenSqlite(options.ledgerPath);

    if (ledger === null) {
      return await finishEmptyInit(prisma, rehearsal);
    }

    await copySqliteToPostgres(prisma, { ledger });
    const parity = await verifySqliteImportParity(prisma, { ledger });

    return await finishVerifiedCutover({
      prisma,
      rehearsal,
      ledgerSourcePath: ledger.sourcePath,
      parity,
    });
  } finally {
    await ledger?.release();
    await prisma.$disconnect();
  }
}

function parseCliOptions(args: readonly string[]): HubCutoverOptions {
  const { values } = parseArgs({
    args: [...args],
    options: {
      "database-url": { type: "string" },
      "ledger-path": { type: "string" },
      rehearsal: { type: "boolean", default: false },
    },
    strict: true,
  });
  const databaseUrl = values["database-url"] ?? Bun.env["DATABASE_URL"];
  if (databaseUrl === undefined || databaseUrl.trim() === "") {
    throw new Error("DATABASE_URL (or --database-url) is required");
  }
  const ledgerPath =
    values["ledger-path"] ??
    Bun.env["LEGACY_SQLITE_PATH"] ??
    DEFAULT_LEGACY_LEDGER_PATH;
  return {
    databaseUrl,
    ledgerPath,
    rehearsal: values.rehearsal,
  };
}

export async function runHubSqliteCutoverCli(
  args: readonly string[] = Bun.argv.slice(2),
): Promise<void> {
  try {
    await cleanupStaleStagingDirs();
    const result = await runHubSqliteCutover(parseCliOptions(args));
    await Bun.write(
      Bun.stdout,
      `${JSON.stringify({ level: "info", message: "hub_sqlite_cutover", ...result })}\n`,
    );
  } catch (error) {
    await Bun.write(
      Bun.stderr,
      `${JSON.stringify({
        level: "error",
        message: "hub_sqlite_cutover_failed",
        error: error instanceof Error ? error.message : String(error),
      })}\n`,
    );
    process.exit(1);
  }
}

if (import.meta.main) {
  await runHubSqliteCutoverCli();
}
