import { runWithConsoleErrorReporting } from "@shepherdjerred/console-server";
import { runCliPrismaMigrations } from "@shepherdjerred/prisma-migrator";
import { resolveAgentsMigrationsDir, runAgentsSmoke } from "#server/smoke.ts";

if (process.argv.includes("--smoke")) {
  await runAgentsSmoke(resolveAgentsMigrationsDir());
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "agents",
    migrationsDir: resolveAgentsMigrationsDir(),
    connectionStringEnvVars: ["AGENTS_DATABASE_URL", "DATABASE_URL"],
  });
} else {
  await runWithConsoleErrorReporting(async () => {
    const { main } = await import("#server/index.ts");
    await main();
  });
}
