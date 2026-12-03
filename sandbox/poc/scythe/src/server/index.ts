import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "#generated/prisma/client.ts";
import { createScytheApp } from "#server/app.ts";
import { createMemoryRepo } from "#server/memory-repo.ts";
import { createScythePrismaRepo } from "#server/prisma-repo.ts";
import type { ScytheRepository } from "#server/repo-types.ts";

export function createRepositoryFromEnv(): {
  readonly repo: ScytheRepository;
  readonly close: () => Promise<void>;
} {
  const databaseUrl = Bun.env["DATABASE_URL"]?.trim();
  if (databaseUrl !== undefined && databaseUrl.length > 0) {
    const prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: databaseUrl }),
    });
    return {
      repo: createScythePrismaRepo(prisma),
      close: () => prisma.$disconnect(),
    };
  }
  return {
    repo: createMemoryRepo(),
    close: async () => {
      // No-op for in-memory repository.
    },
  };
}

if (import.meta.main) {
  const port = Number(Bun.env["PORT"] ?? 7450);
  const { repo, close } = createRepositoryFromEnv();
  const app = createScytheApp({ repo });
  const server = Bun.serve({
    hostname: "0.0.0.0",
    port,
    fetch: app.fetch,
    idleTimeout: 60,
  });
  console.warn(
    `Scythe server listening on http://127.0.0.1:${String(server.port)}`,
  );

  const shutdown = async () => {
    await server.stop(true);
    await close();
    process.exit(0);
  };
  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });
}
