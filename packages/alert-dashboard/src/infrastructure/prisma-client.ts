import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "#generated/prisma/client/index.js";

const POSTGRES_URL_PATTERN = /^postgres(?:ql)?:\/\//u;

export function createPrismaClient(databaseUrl: string): PrismaClient {
  if (!POSTGRES_URL_PATTERN.test(databaseUrl)) {
    throw new Error("DATABASE_URL must be a postgres:// or postgresql:// URL");
  }
  const adapter = new PrismaPg({ connectionString: databaseUrl });
  return new PrismaClient({ adapter });
}
