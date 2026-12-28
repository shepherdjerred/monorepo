import { runWithConsoleErrorReporting } from "@shepherdjerred/console-server";
import { runCliPrismaMigrations } from "@shepherdjerred/prisma-migrator";
import { resolveFlagsMigrationsDir, runFlagsSmoke } from "./smoke/index.ts";

if (process.argv.includes("--smoke")) {
  const clientRoot = Bun.env["FLAGS_CLIENT_ROOT"]?.trim();
  await runFlagsSmoke(
    resolveFlagsMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "flags",
    migrationsDir: resolveFlagsMigrationsDir(),
    connectionStringEnvVars: ["FLAGS_DATABASE_URL", "DATABASE_URL"],
  });
} else if (process.argv.includes("--import-sqlite")) {
  const { runImportSqliteCli } = await import("./migration/import-sqlite.ts");
  await runImportSqliteCli(
    process.argv.slice(2).filter((arg) => arg !== "--import-sqlite"),
  );
} else {
  await runWithConsoleErrorReporting(async () => {
    const { startServer } = await import("./server.ts");
    await startServer(
      Number(Bun.env["PORT"] ?? "7360"),
      Bun.env["HOST"] ?? "0.0.0.0",
    );
  });
}
