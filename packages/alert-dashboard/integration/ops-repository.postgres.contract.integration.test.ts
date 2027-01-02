import path from "node:path";
import { postgresStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeOpsRepositoryContract } from "#test/ops-repository.contract.ts";
import { createPrismaClient } from "#infrastructure/prisma-client";
import { PrismaOpsRepository } from "#infrastructure/prisma-ops-repository";

describeOpsRepositoryContract(
  "postgres",
  postgresStoreHarness({
    packageRoot: path.resolve(import.meta.dir, ".."),
    prefix: "tracker",
    build: (databaseUrl) => {
      const prisma = createPrismaClient(databaseUrl);
      const store = new PrismaOpsRepository(prisma);
      return {
        store,
        close: async () => {
          await prisma.$disconnect();
        },
      };
    },
  }),
);
