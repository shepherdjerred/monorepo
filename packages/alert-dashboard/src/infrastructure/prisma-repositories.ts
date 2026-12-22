import { createPrismaClient } from "#infrastructure/prisma-client";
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
} {
  const prisma = createPrismaClient(databaseUrl);
  return {
    ledger: new PrismaAlertLedgerRepository(prisma),
    ops: new PrismaOpsRepository(prisma),
    ci: new PrismaCiDashboardRepository(prisma),
    reports: new PrismaReportRepository(prisma),
  };
}
