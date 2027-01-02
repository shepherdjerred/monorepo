import path from "node:path";
import { postgresStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeManualLinkRepositoryContract } from "#test/manual-link-repository.contract.ts";
import {
  createDatabase,
  createPrismaManualLinkRepository,
} from "#infrastructure/db.ts";

describeManualLinkRepositoryContract(
  "postgres",
  postgresStoreHarness({
    packageRoot: path.resolve(import.meta.dir, "../.."),
    prefix: "tracker",
    build: (databaseUrl) => {
      const store = createPrismaManualLinkRepository(
        createDatabase(databaseUrl),
      );
      return { store, close: store.close };
    },
  }),
);
