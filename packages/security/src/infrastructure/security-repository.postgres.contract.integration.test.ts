import path from "node:path";
import { postgresStoreHarness } from "@shepherdjerred/test-postgres/contract";
import {
  createPrismaSecurityRepository,
  createSecurityDatabase,
} from "#infrastructure/prisma-repository.ts";
import { describeSecurityRepositoryContract } from "#test/security-repository.contract.ts";

describeSecurityRepositoryContract(
  "postgres",
  postgresStoreHarness({
    packageRoot: path.resolve(import.meta.dir, "../.."),
    prefix: "tracker",
    databaseUrlEnv: "SECURITY_DATABASE_URL",
    build: (databaseUrl) => {
      const store = createPrismaSecurityRepository(
        createSecurityDatabase(databaseUrl),
      );
      return { store, close: store.close };
    },
  }),
);
