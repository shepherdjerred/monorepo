import path from "node:path";
import { postgresStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeIncidentsRepositoryContract } from "#test/incidents-repository.contract.ts";
import {
  createIncidentsDatabase,
  createPrismaIncidentsRepository,
} from "#infrastructure/prisma-repository.ts";

describeIncidentsRepositoryContract(
  "postgres",
  postgresStoreHarness({
    packageRoot: path.resolve(import.meta.dir, "../.."),
    prefix: "tracker",
    databaseUrlEnv: "INCIDENTS_DATABASE_URL",
    build: (databaseUrl) => {
      const store = createPrismaIncidentsRepository(
        createIncidentsDatabase(databaseUrl),
      );
      return { store, close: store.close };
    },
  }),
);
