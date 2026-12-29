import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "#generated/prisma/client.ts";

const DEFAULT_POOL_MAX = 25;

export function createDatabase(connectionString: string): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString, max: DEFAULT_POOL_MAX }),
  });
}

export type Database = ReturnType<typeof createDatabase>;
