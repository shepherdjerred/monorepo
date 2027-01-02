import path from "node:path";
import { postgresStoreHarness } from "@shepherdjerred/test-postgres/contract";
import {
  ANALYTICS_CONTRACT_START,
  describeAnalyticsRepositoryContract,
} from "#test/analytics-repository.contract.ts";
import {
  createDatabaseHandle,
  createPrismaAnalyticsRepository,
} from "#infrastructure/prisma/prisma-repository.ts";

describeAnalyticsRepositoryContract(
  "postgres",
  postgresStoreHarness({
    packageRoot: path.resolve(import.meta.dir, "../.."),
    prefix: "tracker",
    start: ANALYTICS_CONTRACT_START,
    build: (databaseUrl) => {
      const store = createPrismaAnalyticsRepository(
        createDatabaseHandle(databaseUrl),
      );
      return { store, close: store.close };
    },
  }),
);
