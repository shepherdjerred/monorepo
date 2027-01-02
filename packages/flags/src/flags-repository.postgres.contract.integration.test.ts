import path from "node:path";
import { postgresStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeFlagsRepositoryContract } from "#test/flags-repository.contract.ts";
import { PostgresFlagsStore } from "./postgres-store.ts";

describeFlagsRepositoryContract(
  "postgres",
  postgresStoreHarness({
    packageRoot: path.resolve(import.meta.dir, ".."),
    prefix: "tracker",
    build: async (databaseUrl, clock) => {
      const store = await PostgresFlagsStore.open(databaseUrl, {
        now: () => clock.now(),
      });
      return { store, close: () => store.close() };
    },
  }),
);
