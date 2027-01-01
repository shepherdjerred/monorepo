import { createLogger } from "@shepherdjerred/otel-ts/logger";
import { runWithServerErrors } from "@shepherdjerred/errors-config/server";
import { runPrismaMigrations } from "@shepherdjerred/prisma-migrator";
import { resolveGolinkMigrationsDir, runGolinkSmoke } from "./smoke.ts";

if (process.argv.includes("--smoke")) {
  const clientRoot = Bun.env["GOLINK_CLIENT_ROOT"]?.trim();
  const platformModelPath = Bun.env["GOLINK_PLATFORM_MODEL_PATH"]?.trim();
  await runGolinkSmoke(
    resolveGolinkMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
    platformModelPath !== undefined && platformModelPath.length > 0
      ? platformModelPath
      : undefined,
  );
} else if (process.argv.includes("--migrate")) {
  const connectionString = Bun.env["DATABASE_URL"]?.trim();
  if (connectionString === undefined || connectionString.length === 0) {
    throw new Error("DATABASE_URL is required for --migrate");
  }
  const logger = createLogger({ service: "golink", module: "migrate" });
  const result = await runPrismaMigrations({
    connectionString,
    migrationsDir: resolveGolinkMigrationsDir(),
  });
  logger.info("golink_migrations_completed", {
    applied: result.applied,
    alreadyApplied: result.alreadyApplied,
  });
} else if (process.argv.includes("--handover-tailscale")) {
  await import("./handover-tailscale.ts");
} else {
  await runWithServerErrors(async () => {
    await import("./main.ts");
  });
}
