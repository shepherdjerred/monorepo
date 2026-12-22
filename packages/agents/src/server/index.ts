import { createAgentsDatabase } from "#infrastructure/prisma-transaction.ts";
import path from "node:path";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";
import {
  createLlmGatewayUsageClient,
  createNoopUsageClient,
  type LlmGatewayUsageClient,
} from "#infrastructure/llm-gateway-usage.ts";
import {
  createMemoryArchive,
  type AgentsArchive,
} from "#infrastructure/plan-store.ts";
import { createPrismaAgentsRepository } from "#infrastructure/prisma-repository.ts";
import type { AgentsRepository } from "#infrastructure/repository.ts";
import { createS3GatewayArchive } from "#infrastructure/s3-gateway-archive.ts";
import { createAgentsServer } from "#server/app.ts";
import { loadAgentsConfig } from "#server/config.ts";
import { seedFixtureData } from "#server/fixture-seed.ts";

export async function main(argv: readonly string[] = Bun.argv.slice(2)) {
  const fixtureMode = argv.includes("--fixture");
  const config = loadAgentsConfig(Bun.env, { fixtureMode });

  let repository: AgentsRepository;
  let archive: AgentsArchive;
  let usageClient: LlmGatewayUsageClient;

  if (config.fixtureMode) {
    repository = new InMemoryAgentsRepository();
    const seeded = await seedFixtureData(repository);
    archive = seeded.archive;
    usageClient = createNoopUsageClient();
  } else {
    if (config.databaseUrl === undefined) {
      throw new Error(
        "AGENTS_DATABASE_URL is required unless started with --fixture",
      );
    }
    const prisma = createAgentsDatabase(config.databaseUrl);
    repository = createPrismaAgentsRepository(prisma);
    usageClient =
      config.llmGateway === undefined
        ? createNoopUsageClient()
        : createLlmGatewayUsageClient(config.llmGateway);
    if (config.s3Archive === undefined) {
      console.warn(
        "[agents] S3 archive environment variables not fully configured; falling back to in-memory archive",
      );
      archive = createMemoryArchive();
    } else {
      archive = createS3GatewayArchive({
        s3: config.s3Archive,
        gateway: config.llmGateway,
      });
    }
  }

  const staticDir =
    config.staticDir ?? path.resolve(import.meta.dir, "../../dist/client");

  const consoleServer = createAgentsServer({
    port: config.port,
    hostname: config.host,
    repository,
    archive,
    usageClient,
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
