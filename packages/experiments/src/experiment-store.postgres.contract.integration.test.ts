import path from "node:path";
import { postgresStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeExperimentStoreContract } from "./experiment-store.contract.ts";
import { createPostgresExperimentStore } from "./postgres.ts";

describeExperimentStoreContract(
  "postgres",
  postgresStoreHarness({
    packageRoot: path.resolve(import.meta.dir, ".."),
    prefix: "tracker",
    build: (databaseUrl) => {
      const store = createPostgresExperimentStore(databaseUrl);
      return { store, close: store.close };
    },
  }),
);
