import path from "node:path";
import { postgresStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeReportRepositoryContract } from "#test/report-repository.contract.ts";
import { createPrismaClient } from "#infrastructure/prisma-client";
import { PrismaReportRepository } from "#infrastructure/reports/prisma-report-repository";

describeReportRepositoryContract(
  "postgres",
  postgresStoreHarness({
    packageRoot: path.resolve(import.meta.dir, ".."),
    prefix: "tracker",
    build: (databaseUrl) => {
      const prisma = createPrismaClient(databaseUrl);
      const store = new PrismaReportRepository(prisma);
      return {
        store,
        close: async () => {
          await prisma.$disconnect();
        },
      };
    },
  }),
);
