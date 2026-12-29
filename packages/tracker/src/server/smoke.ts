import path from "node:path";
import { verifyConsoleSpaSmoke } from "@shepherdjerred/console-server";
import {
  assertMigrationsPresent,
  resolveMigrationsDir,
} from "@shepherdjerred/prisma-migrator";
import { createTrackerDispatchClient } from "#infrastructure/agents-dispatch.ts";
import { createTrackerAgentsReporter } from "#infrastructure/agents-registry.ts";
import { Attachments } from "#infrastructure/attachments.ts";
import { Catalog } from "#infrastructure/catalog.ts";
import { createChangeHub } from "#infrastructure/change-hub.ts";
import { Collaboration } from "#infrastructure/collaboration.ts";
import { BootstrapSchema } from "#infrastructure/config.ts";
import { createDatabase } from "#infrastructure/database.ts";
import { Forum } from "#infrastructure/forum.ts";
import { Issues } from "#infrastructure/issues.ts";
import { Mentions } from "#infrastructure/mentions/index.ts";
import { createObjectStore } from "#infrastructure/object-store.ts";
import { PrismaUnitOfWork } from "#infrastructure/prisma-unit-of-work.ts";
import { createApp } from "./app.ts";

const SMOKE_DATABASE_URL = "postgresql://smoke:smoke@127.0.0.1:15432/tracker";

export async function runTrackerSmoke(
  migrationsDir: string,
  clientRoot?: string,
): Promise<void> {
  const migrationCount = await assertMigrationsPresent(migrationsDir);
  const config = BootstrapSchema.parse({
    DATABASE_URL: SMOKE_DATABASE_URL,
    HOST: "127.0.0.1",
    PORT: "7351",
    S3_ENDPOINT: "http://127.0.0.1:18333",
    S3_BUCKET: "tracker-smoke",
    AWS_ACCESS_KEY_ID: "smoke",
    AWS_SECRET_ACCESS_KEY: "smoke",
    ENVIRONMENT: "test",
  });
  const database = createDatabase(config.DATABASE_URL);
  const unit = new PrismaUnitOfWork(database);
  const store = createObjectStore(config);
  const changes = createChangeHub(config.DATABASE_URL);
  const agents = createTrackerAgentsReporter({
    baseUrl: undefined,
    token: undefined,
    publicOrigin: undefined,
  });
  const dispatch = createTrackerDispatchClient({
    baseUrl: undefined,
    token: undefined,
  });

  const app = createApp({
    ...(clientRoot === undefined ? {} : { clientRoot }),
    forum: new Forum(database, unit, agents),
    forumEnabled: () => Promise.resolve(true),
    issues: new Issues(database, unit, agents),
    mentions: new Mentions(database, {
      publicOrigin: undefined,
      incidentsApiUrl: undefined,
    }),
    collaboration: new Collaboration(database, unit, agents, dispatch),
    catalog: new Catalog(unit),
    attachments: new Attachments(database, unit, store),
    dispatch,
    attachmentMaxBytes: () => Promise.resolve(25 * 1024 * 1024),
    liveUpdatesEnabled: () => Promise.resolve(false),
    changes,
  });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: app.fetch,
  });
  try {
    await verifyConsoleSpaSmoke({
      origin: `http://127.0.0.1:${String(server.port)}`,
      pagePath: "/issues/AI-1",
    });
  } finally {
    await changes.stop();
    await server.stop();
    await database.$disconnect();
  }

  process.stdout.write(
    `tracker smoke passed (${String(migrationCount)} migrations)\n`,
  );
}

export function resolveTrackerMigrationsDir(): string {
  return resolveMigrationsDir(
    "TRACKER_MIGRATIONS_DIR",
    path.resolve(import.meta.dir, "../../prisma/migrations"),
  );
}
