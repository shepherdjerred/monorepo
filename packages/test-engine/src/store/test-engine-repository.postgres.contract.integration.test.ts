import path from "node:path";
import { postgresStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeTestEngineRepositoryContract } from "#test/test-engine-repository.contract.ts";
import { createPrismaClient } from "@shepherdjerred/test-engine/db.ts";
import { PrismaTestEngineRepository } from "./repository-prisma.ts";

describeTestEngineRepositoryContract(
  "postgres",
  postgresStoreHarness({
    packageRoot: path.resolve(import.meta.dir, "../.."),
    prefix: "tracker",
    build: (databaseUrl, clock) => {
      const prisma = createPrismaClient(databaseUrl);
      const store = new PrismaTestEngineRepository(prisma, () => clock.now());
      return {
        store,
        close: async () => {
          await prisma.$disconnect();
        },
      };
    },
  }),
);
