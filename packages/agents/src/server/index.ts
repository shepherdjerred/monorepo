import path from "node:path";
import {
  createMemoryBrimArchive,
  openConfiguredBrimArchive,
  type AgentsArchive,
} from "#infrastructure/brim-archive.ts";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";
import {
  createAgentsDatabase,
  createPrismaAgentsRepository,
} from "#infrastructure/prisma-repository.ts";
import type { AgentsRepository } from "#infrastructure/repository.ts";
import { createAgentsServer } from "#server/app.ts";
import { initAgentsBehavior, loadAgentsConfig } from "#server/config.ts";
import { seedFixtureData } from "#server/fixture-seed.ts";

export async function main(argv: readonly string[] = Bun.argv.slice(2)) {
  const fixtureMode = argv.includes("--fixture");
  const config = loadAgentsConfig(Bun.env, { fixtureMode });
  const { behavior, shutdown: shutdownBehavior } = await initAgentsBehavior(
    Bun.env,
  );
  const brimArchiveEnabled = await behavior.value("brimArchiveEnabled");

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

    archive =
      !brimArchiveEnabled || config.brimArchive === undefined
        ? createMemoryBrimArchive()
        : await openConfiguredBrimArchive({
            home: config.brimArchive.home,
            bucket: config.brimArchive.bucket,
            ageIdentity: config.brimArchive.ageIdentity,
            accessKeyId: config.brimArchive.accessKeyId,
            secretAccessKey: config.brimArchive.secretAccessKey,
            loadQuotaSnapshots: () =>
              repository.getBrimFreshSnapshots(new Date()),
          });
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

  process.on("SIGTERM", () => {
    void shutdownBehavior();
  });
  process.on("SIGINT", () => {
    void shutdownBehavior();
  });

  const listening = consoleServer.start();
  return { consoleServer, listening };
}

if (import.meta.main) {
  await main();
}
