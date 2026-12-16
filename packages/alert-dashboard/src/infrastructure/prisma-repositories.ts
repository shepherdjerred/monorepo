import { createPrismaClient } from "#infrastructure/prisma-client";
import { PostgresLlmTraceArchiveStore } from "#infrastructure/postgres-trace-archive-store";
import { PrismaCiDashboardRepository } from "#infrastructure/prisma-ci-dashboard-repository";
import { PrismaOpsRepository } from "#infrastructure/prisma-ops-repository";
import { PrismaAlertLedgerRepository } from "#infrastructure/prisma-repository";
import { PrismaReportRepository } from "#infrastructure/reports/prisma-report-repository";

/** All Hub repositories over one PostgreSQL Prisma client. */
export function createPrismaRepositories(databaseUrl: string): {
  ledger: PrismaAlertLedgerRepository;
  ops: PrismaOpsRepository;
  ci: PrismaCiDashboardRepository;
  reports: PrismaReportRepository;
  traces: PostgresLlmTraceArchiveStore;
} {
  const prisma = createPrismaClient(databaseUrl);
  return {
    ledger: new PrismaAlertLedgerRepository(prisma),
    ops: new PrismaOpsRepository(prisma),
    ci: new PrismaCiDashboardRepository(prisma),
    reports: new PrismaReportRepository(prisma),
    traces: new PostgresLlmTraceArchiveStore(prisma, { ownsClient: false }),
  };
}
