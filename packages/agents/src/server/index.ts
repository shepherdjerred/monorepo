import os from "node:os";
import path from "node:path";
import { DispatchController } from "#domain/dispatch/dispatcher.ts";
import type { ExecutionRuntime } from "#domain/execution-runtime.ts";
import { InMemoryAssignmentsStore } from "#infrastructure/dispatch/in-memory-assignments.ts";
import { createLlmGatewayQuotaSource } from "#infrastructure/dispatch/llm-gateway-quotas.ts";
import { createPrismaAssignmentsStore } from "#infrastructure/dispatch/prisma-assignments.ts";
import { createTrackerForumLeasesSource } from "#infrastructure/dispatch/tracker-forum-leases.ts";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";
import {
  createLlmGatewayUsageClient,
  createNoopUsageClient,
  type LlmGatewayUsageClient,
} from "#infrastructure/llm-gateway-usage.ts";
import type { AgentsArchive } from "#infrastructure/plan-store.ts";
import { createPrismaAgentsRepository } from "#infrastructure/prisma-repository.ts";
import { createAgentsDatabase } from "#infrastructure/prisma-transaction.ts";
import type { AgentsRepository } from "#infrastructure/repository.ts";
import {
  HerdrExecutionRuntime,
  NoopExecutionRuntime,
} from "#infrastructure/runtime/herdr-runtime.ts";
import { writeRuntimeSshConfig } from "#infrastructure/runtime/ssh-config.ts";
import { createS3GatewayArchive } from "#infrastructure/s3-gateway-archive.ts";
import { createAgentsServer } from "#server/app.ts";
import {
  AgentsStartupConfigError,
  REQUIRED_S3_ARCHIVE_ENV_VARS,
  loadAgentsConfig,
  type AgentsServerConfig,
} from "#server/config.ts";
import { seedFixtureData } from "#server/fixture-seed.ts";
import { createFixtureUsageClient } from "#server/fixture-server.ts";

async function buildProductionRuntime(
  config: AgentsServerConfig,
): Promise<ExecutionRuntime> {
  if (config.dispatch.workers.length === 0) {
    return new NoopExecutionRuntime();
  }
  const sshDir = path.join(os.tmpdir(), "agents-herdr-ssh");
  const sshConfigPath = await writeRuntimeSshConfig(
    sshDir,
    config.dispatch.workers,
    { socks5Proxy: config.dispatch.tailscaleSocks5Proxy },
  );
  return new HerdrExecutionRuntime({ sshConfigPath });
}

export async function main(
  argv: readonly string[] = Bun.argv.slice(2),
  env: Readonly<Record<string, string | undefined>> = Bun.env,
) {
  const fixtureMode = argv.includes("--fixture");
  const config = loadAgentsConfig(env, { fixtureMode });

  let repository: AgentsRepository;
  let archive: AgentsArchive;
  let usageClient: LlmGatewayUsageClient;
  let dispatcher: DispatchController;

  if (config.fixtureMode) {
    repository = new InMemoryAgentsRepository();
    const seeded = await seedFixtureData(repository);
    archive = seeded.archive;
    usageClient = createFixtureUsageClient();
    dispatcher = new DispatchController({
      assignments: new InMemoryAssignmentsStore(),
      agents: repository,
      runtime: new NoopExecutionRuntime(),
      quotas: createLlmGatewayQuotaSource(),
      forumLeases: createTrackerForumLeasesSource(),
      workers: config.dispatch.workers,
      enabled: config.dispatch.enabled,
      autoIntakeEnabled: config.dispatch.autoIntakeEnabled,
      now: () => new Date(),
    });
  } else {
    if (config.databaseUrl === undefined) {
      throw new AgentsStartupConfigError(
        "AGENTS_DATABASE_URL is required unless started with --fixture",
        ["AGENTS_DATABASE_URL"],
      );
    }
    if (config.s3Archive === undefined) {
      throw new AgentsStartupConfigError(
        `Missing required S3 archive environment variable(s) (${REQUIRED_S3_ARCHIVE_ENV_VARS.join(", ")}) unless started with --fixture`,
        REQUIRED_S3_ARCHIVE_ENV_VARS,
      );
    }
    const prisma = createAgentsDatabase(config.databaseUrl);
    repository = createPrismaAgentsRepository(prisma);
    usageClient =
      config.llmGateway === undefined
        ? createNoopUsageClient()
        : createLlmGatewayUsageClient(config.llmGateway);
    archive = createS3GatewayArchive({
      s3: config.s3Archive,
      gateway: config.llmGateway,
    });
    const runtime = await buildProductionRuntime(config);
    dispatcher = new DispatchController({
      assignments: createPrismaAssignmentsStore(prisma),
      agents: repository,
      runtime,
      quotas: createLlmGatewayQuotaSource({
        adminUrl: config.llmGateway?.adminUrl,
        adminToken: config.llmGateway?.adminToken,
      }),
      forumLeases: createTrackerForumLeasesSource({
        trackerApiUrl: config.dispatch.trackerApiUrl,
        workerIds: config.dispatch.workers.map((worker) => worker.id),
      }),
      workers: config.dispatch.workers,
      enabled: config.dispatch.enabled,
      autoIntakeEnabled: config.dispatch.autoIntakeEnabled,
      now: () => new Date(),
    });
  }

  const consoleServer = createAgentsServer({
    port: config.port,
    hostname: config.host,
    repository,
    archive,
    usageClient,
    dispatcher,
    tokens: config.tokens,
    ...(config.tailscale === undefined ? {} : { tailscale: config.tailscale }),
    hubPublicOrigin: config.hubPublicOrigin,
    enforceAuth: !config.fixtureMode,
  });

  const listening = consoleServer.start();
  return { consoleServer, listening, archive };
}

if (import.meta.main) {
  await main();
}
