import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "#generated/prisma/client/index.js";

const POSTGRES_URL_PATTERN = /^postgres(?:ql)?:\/\//u;

export function hubPoolConfig(databaseUrl: string) {
  if (!POSTGRES_URL_PATTERN.test(databaseUrl)) {
    throw new Error("DATABASE_URL must be a postgres:// or postgresql:// URL");
  }
  return {
    connectionString: databaseUrl,
    application_name: "alert-dashboard",
    max: 25,
    connectionTimeoutMillis: 15_000,
    idleTimeoutMillis: 30_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
  };
}

export function createPrismaClient(databaseUrl: string): PrismaClient {
  const adapter = new PrismaPg(hubPoolConfig(databaseUrl), {
    onPoolError: (error) => {
      console.warn(
        JSON.stringify({
          message: "hub_database_idle_client_error",
          errorType: error.name,
        }),
      );
    },
  });
  return new PrismaClient({ adapter });
}
