import path from "node:path";
import { psqlMaintenanceCommandsAsync } from "@shepherdjerred/test-postgres";
import { afterAll, beforeAll } from "vitest";
import type { PrismaClient } from "#generated/prisma/client.ts";
import { PrismaFacetStore } from "../v1/stores/prisma-store.ts";
import { describeFacetStoreContract } from "./contract/facet-store-contract.ts";
import { provisionMigratedTestPrisma } from "./test-pg-helpers.ts";

const packageRoot = path.resolve(import.meta.dir, "../..");
const dbSuffix = crypto.randomUUID().replaceAll("-", "");
const dbName = `tasknotes_contract_${dbSuffix}`;

let superUrl = "";
let prisma: PrismaClient | undefined;

beforeAll(async () => {
  const provisioned = await provisionMigratedTestPrisma(dbName, packageRoot);
  superUrl = provisioned.superUrl;
  prisma = provisioned.prisma;
});

afterAll(async () => {
  if (prisma !== undefined) {
    await prisma.$disconnect();
  }
  if (superUrl !== "") {
    await psqlMaintenanceCommandsAsync(
      [`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`],
      { adminUrl: superUrl },
    );
  }
});

describeFacetStoreContract("PrismaFacetStore", async () => {
  if (prisma === undefined) {
    throw new Error("Prisma client not initialized");
  }
  await prisma.$executeRawUnsafe('TRUNCATE TABLE "User" CASCADE');
  return new PrismaFacetStore(prisma);
});
