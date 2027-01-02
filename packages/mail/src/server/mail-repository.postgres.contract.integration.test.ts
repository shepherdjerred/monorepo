import path from "node:path";
import { postgresStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeMailRepositoryContract } from "#test/mail-repository.contract.ts";
import { PostgresMailStore } from "./postgres/store.ts";

describeMailRepositoryContract(
  "postgres",
  postgresStoreHarness({
    packageRoot: path.resolve(import.meta.dir, "../.."),
    prefix: "tracker",
    build: async (databaseUrl, clock) => {
      const store = await PostgresMailStore.connect(databaseUrl, {
        nowIso: clock.iso(),
      });
      return { store, close: () => store.close() };
    },
  }),
);
