import { createAgentsDatabase } from "#infrastructure/prisma-transaction.ts";
import path from "node:path";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";
import {
  createMemoryArchive,
  type AgentsArchive,
} from "#infrastructure/plan-store.ts";
import { createPrismaAgentsRepository } from "#infrastructure/prisma-repository.ts";
import type { AgentsRepository } from "#infrastructure/repository.ts";
import { createAgentsServer } from "#server/app.ts";
import { loadAgentsConfig } from "#server/config.ts";
import { seedFixtureData } from "#server/fixture-seed.ts";

export async function main(argv: readonly string[] = Bun.argv.slice(2)) {
  const fixtureMode = argv.includes("--fixture");
  const config = loadAgentsConfig(Bun.env, { fixtureMode });

  let repository: AgentsRepository;
  let archive: AgentsArchive;

  if (config.fixtureMode) {
    repository = new InMemoryAgentsRepository();
    const seeded = await seedFixtureData(repository);
    archive = seeded.archive;
  } else {
    if (config.databaseUrl === undefined) {
      throw new Error(
        "AGENTS_DATABASE_URL is required unless started with --fixture",
      );
    }
    const prisma = createAgentsDatabase(config.databaseUrl);
    repository = createPrismaAgentsRepository(prisma);
    archive = createMemoryArchive();
  }

  const staticDir =
    config.staticDir ?? path.resolve(import.meta.dir, "../../dist/client");

  const consoleServer = createAgentsServer({
    port: config.port,
    hostname: config.host,
    repository,
    archive,
    tokens: config.tokens,
    ...(config.tailscale === undefined ? {} : { tailscale: config.tailscale }),
    staticDir,
    enforceAuth: !config.fixtureMode,
  });

  const listening = consoleServer.start();
  return { consoleServer, listening };
}

if (import.meta.main) {
  await main();
}
