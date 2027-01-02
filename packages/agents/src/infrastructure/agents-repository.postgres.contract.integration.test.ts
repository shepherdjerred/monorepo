import path from "node:path";
import { postgresStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeAgentsRepositoryContract } from "#test/agents-repository.contract.ts";
import { createPrismaAgentsRepository } from "#infrastructure/prisma-repository.ts";
import { createAgentsDatabase } from "#infrastructure/prisma-transaction.ts";

describeAgentsRepositoryContract(
  "postgres",
  postgresStoreHarness({
    packageRoot: path.resolve(import.meta.dir, "../.."),
    prefix: "tracker",
    databaseUrlEnv: "AGENTS_DATABASE_URL",
    build: (databaseUrl) => {
      const store = createPrismaAgentsRepository(
        createAgentsDatabase(databaseUrl),
      );
      return { store, close: store.close };
    },
  }),
);
