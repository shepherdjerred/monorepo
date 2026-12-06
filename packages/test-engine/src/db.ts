import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "#generated/prisma/client.ts";

/** The driver adapter the generated Prisma client takes for PostgreSQL. */
export function createDatabaseAdapter(connectionString: string): PrismaPg {
  return new PrismaPg({ connectionString });
}

export function createPrismaClient(connectionString: string): PrismaClient {
  return new PrismaClient({
    adapter: createDatabaseAdapter(connectionString),
  });
}
