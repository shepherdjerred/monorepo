import * as Sentry from "@sentry/bun";
import { reportingOptionsFromEnv } from "@shepherdjerred/bugsink-config/server";
import { runCliPrismaMigrations } from "@shepherdjerred/prisma-migrator";
import { resolveFeedsMigrationsDir, runFeedsSmoke } from "./smoke.ts";

if (process.argv.includes("--smoke")) {
  const clientRoot = Bun.env["FEEDS_CLIENT_ROOT"]?.trim();
  await runFeedsSmoke(
    resolveFeedsMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "feeds",
    migrationsDir: resolveFeedsMigrationsDir(),
  });
} else {
  Sentry.init(reportingOptionsFromEnv());
  await import("./main.ts");
}
