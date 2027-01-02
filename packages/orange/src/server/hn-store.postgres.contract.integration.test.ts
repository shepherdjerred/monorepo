import path from "node:path";
import { postgresStoreHarness } from "@shepherdjerred/test-postgres/contract";
import { describeHnStoreContract } from "#test/hn-store.contract.ts";
import { PrismaHnStore } from "./store-prisma.ts";

describeHnStoreContract(
  "postgres",
  postgresStoreHarness({
    packageRoot: path.resolve(import.meta.dir, "../.."),
    prefix: "tracker",
    build: (databaseUrl) => {
      const store = new PrismaHnStore(databaseUrl);
      return { store, close: () => store.close() };
    },
  }),
);
