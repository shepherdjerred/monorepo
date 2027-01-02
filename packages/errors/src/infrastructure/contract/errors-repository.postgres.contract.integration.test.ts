import path from "node:path";
import { postgresStoreHarness } from "@shepherdjerred/test-postgres/contract";
import {
  createDatabase,
  createPrismaErrorsRepository,
} from "#infrastructure/db.ts";
import { describeErrorsRepositoryContract } from "#test/errors-repository.contract.ts";

describeErrorsRepositoryContract(
  "postgres",
  postgresStoreHarness({
    packageRoot: path.resolve(import.meta.dir, "../../.."),
    prefix: "tracker",
    build: (databaseUrl, clock) => {
      const store = createPrismaErrorsRepository(createDatabase(databaseUrl), {
        now: () => clock.now(),
      });
      return { store, close: store.close };
    },
  }),
);
