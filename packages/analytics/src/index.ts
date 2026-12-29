import { runWithConsoleErrorReporting } from "@shepherdjerred/console-server";
import { runCliPrismaMigrations } from "@shepherdjerred/prisma-migrator";
import {
  resolveAnalyticsMigrationsDir,
  runAnalyticsSmoke,
} from "#server/smoke.ts";

function optionalEnv(name: string): string | undefined {
  const value = Bun.env[name]?.trim();
  return value !== undefined && value.length > 0 ? value : undefined;
}

if (process.argv.includes("--smoke")) {
  const clientRoot = optionalEnv("ANALYTICS_CLIENT_ROOT");
  const sitesConfigPath = optionalEnv("ANALYTICS_SITES_CONFIG_PATH");
  const trackerBundlePath = optionalEnv("ANALYTICS_TRACKER_BUNDLE_PATH");
  await runAnalyticsSmoke({
    migrationsDir: resolveAnalyticsMigrationsDir(),
    ...(clientRoot === undefined ? {} : { clientRoot }),
    ...(sitesConfigPath === undefined ? {} : { sitesConfigPath }),
    ...(trackerBundlePath === undefined ? {} : { trackerBundlePath }),
  });
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "analytics",
    migrationsDir: resolveAnalyticsMigrationsDir(),
  });
} else {
  await runWithConsoleErrorReporting(async () => {
    const { startAnalyticsService } = await import("#server/index.ts");
    await startAnalyticsService();
  });
}
