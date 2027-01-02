import path from "node:path";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
} from "@shepherdjerred/prisma-migrator";
import { DispatchController } from "#domain/dispatch/dispatcher.ts";
import { createLlmGatewayQuotaSource } from "#infrastructure/dispatch/llm-gateway-quotas.ts";
import { createPrismaAssignmentsStore } from "#infrastructure/dispatch/prisma-assignments.ts";
import { createTrackerForumLeasesSource } from "#infrastructure/dispatch/tracker-forum-leases.ts";
import { createNoopUsageClient } from "#infrastructure/llm-gateway-usage.ts";
import { createMemoryArchive } from "#infrastructure/plan-store.ts";
import { createPrismaAgentsRepository } from "#infrastructure/prisma-repository.ts";
import { createAgentsDatabase } from "#infrastructure/prisma-transaction.ts";
import { NoopExecutionRuntime } from "#infrastructure/runtime/herdr-runtime.ts";
import { createAgentsServer } from "#server/app.ts";

const SMOKE_DATABASE_URL = "postgresql://smoke:smoke@127.0.0.1:15432/agents";

export async function runAgentsSmoke(migrationsDir: string): Promise<void> {
  const migrationCount = await assertMigrationsPresent(migrationsDir);
  const prisma = createAgentsDatabase(SMOKE_DATABASE_URL);
  const repository = createPrismaAgentsRepository(prisma);
  const dispatcher = new DispatchController({
    assignments: createPrismaAssignmentsStore(prisma),
    agents: repository,
    runtime: new NoopExecutionRuntime(),
    quotas: createLlmGatewayQuotaSource(),
    forumLeases: createTrackerForumLeasesSource(),
    workers: [],
    enabled: false,
    autoIntakeEnabled: false,
    now: () => new Date(),
  });

  const consoleServer = createAgentsServer({
    port: 0,
    hostname: "127.0.0.1",
    repository,
    archive: createMemoryArchive(),
    usageClient: createNoopUsageClient(),
    dispatcher,
    tokens: {},
    hubPublicOrigin: "http://127.0.0.1",
    enforceAuth: true,
  });

  const listening = consoleServer.start({ handleSignals: false });
  try {
    const health = await fetch(
      `http://127.0.0.1:${String(listening.port)}/healthz`,
      { signal: AbortSignal.timeout(5000) },
    );
    if (!health.ok) {
      throw new Error(
        `Smoke /healthz failed with status ${String(health.status)}`,
      );
    }
  } finally {
    await consoleServer.stop();
    await prisma.$disconnect();
  }

  process.stdout.write(
    `agents smoke passed (${String(migrationCount)} migrations)\n`,
  );
}

export function resolveAgentsMigrationsDir(): string {
  return resolveMigrationsDir(
    "AGENTS_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../../prisma/migrations"),
  );
}
