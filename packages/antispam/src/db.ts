import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "#generated/prisma/client.ts";

/** The driver adapter the generated Prisma client takes for PostgreSQL. */
export function createDatabaseAdapter(connectionString: string): PrismaPg {
  return new PrismaPg({ connectionString });
}

/** Creates a Prisma client configured with the PostgreSQL driver adapter. */
export function createPrismaClient(connectionString: string): PrismaClient {
  const adapter = createDatabaseAdapter(connectionString);
  return new PrismaClient({ adapter });
}
