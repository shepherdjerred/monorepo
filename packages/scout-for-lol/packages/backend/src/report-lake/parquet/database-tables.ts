import type { UnscopedPrismaClient } from "#src/database/tenancy/unscoped.ts";
import { writeAccountsParquet } from "#src/report-lake/compact-accounts.ts";
import { writeRankChangesParquet } from "#src/report-lake/rank-changes/write-rank-changes.ts";

/** The tables every fold and rebuild derives whole from PostgreSQL. */
export async function writeDatabaseTables(
  prisma: UnscopedPrismaClient,
  buildDir: string,
  abortSignal?: AbortSignal,
): Promise<{ accountRows: number; rankChangeRows: number }> {
  return {
    accountRows: await writeAccountsParquet(prisma, buildDir, abortSignal),
    rankChangeRows: await writeRankChangesParquet({
      prisma,
      buildDir,
      abortSignal,
    }),
  };
}
