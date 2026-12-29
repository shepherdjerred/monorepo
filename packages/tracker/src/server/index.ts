import { runCliPrismaMigrations } from "@shepherdjerred/prisma-migrator";
import { runWithTrackerErrors } from "#infrastructure/observability.ts";
import { resolveTrackerMigrationsDir, runTrackerSmoke } from "./smoke.ts";

if (process.argv.includes("--smoke")) {
  const clientRoot = Bun.env["TRACKER_CLIENT_ROOT"]?.trim();
  await runTrackerSmoke(
    resolveTrackerMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "tracker",
    migrationsDir: resolveTrackerMigrationsDir(),
  });
} else {
  await runWithTrackerErrors(async () => {
    await import("./main.ts");
  });
}
