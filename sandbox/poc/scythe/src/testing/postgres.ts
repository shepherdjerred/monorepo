import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaPg } from "@prisma/adapter-pg";
import {
  createTemplateTestDatabase,
  ensureTemplateDatabase,
  envWithPostgresBin,
  runCommandAsync,
} from "../../../../../packages/test-postgres/src/index.ts";
import { PrismaClient } from "#generated/prisma/client.ts";

const packageRoot = fileURLToPath(new URL("../..", import.meta.url));
const migrationsDir = path.join(packageRoot, "prisma/migrations");

export function createDatabase(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}

async function populateScytheTemplate(
  templateUrl: string,
  allowAnyMajor: boolean,
): Promise<void> {
  const result = await runCommandAsync(["bun", "run", "migrate:deploy"], {
    cwd: packageRoot,
    env: envWithPostgresBin({ DATABASE_URL: templateUrl }, { allowAnyMajor }),
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `Scythe template migrate:deploy failed: ${result.stderr || result.stdout}`,
    );
  }
}

async function noopStop(): Promise<void> {
  // Shared local PostgreSQL server stays up across test processes.
}

/** Ensures the hash-scoped Scythe template database on the shared local PostgreSQL harness. */
export async function startTestPostgres() {
  const configuredAdmin = Bun.env["SCYTHE_TEST_ADMIN_URL"]?.trim();
  const adminUrl =
    configuredAdmin === undefined || configuredAdmin === ""
      ? undefined
      : configuredAdmin;
  const ensured = await ensureTemplateDatabase({
    prefix: "tracker",
    user: "tracker",
    adminUrl,
    migrationsDir,
    populate: (templateUrl) =>
      populateScytheTemplate(templateUrl, adminUrl !== undefined),
  });
  return {
    adminUrl: ensured.adminUrl,
    templateUrl: ensured.templateUrl,
    stop: noopStop,
  };
}

export async function cloneTestDatabase(adminUrl: string) {
  const handle = await createTemplateTestDatabase({
    prefix: "tracker",
    user: "tracker",
    adminUrl,
    migrationsDir,
    populate: (templateUrl) => populateScytheTemplate(templateUrl, true),
  });
  const database = createDatabase(handle.url);
  const close = async () => {
    await database.$disconnect();
    await handle.drop();
  };
  return {
    database,
    url: handle.url,
    close,
  };
}
