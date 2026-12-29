import { runWithConsoleErrorReporting } from "@shepherdjerred/console-server";
import { runCliPrismaMigrations } from "@shepherdjerred/prisma-migrator";
import { runMailSqliteImportCli } from "./migration/import-sqlite.ts";
import { resolveMailMigrationsDir, runMailSmoke } from "./smoke.ts";

async function startMailMain(): Promise<void> {
  const running = await runWithConsoleErrorReporting(async () => {
    const { startMailServer } = await import("./server/server.ts");
    return startMailServer();
  });

  let shuttingDown = false;
  async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    console.warn(`mail received ${signal}; shutting down`);
    await running.stop();
    process.exit(0);
  }

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
}

if (process.argv.includes("--smoke")) {
  const clientRoot = Bun.env["MAIL_CLIENT_ROOT"]?.trim();
  await runMailSmoke(
    resolveMailMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "mail",
    migrationsDir: resolveMailMigrationsDir(),
  });
} else if (process.argv.includes("--import-sqlite")) {
  await runMailSqliteImportCli(
    process.argv.slice(2).filter((arg) => arg !== "--import-sqlite"),
  );
} else {
  await startMailMain();
}
