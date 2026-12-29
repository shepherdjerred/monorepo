import { runWithConsoleErrorReporting } from "@shepherdjerred/console-server";
import { runCliPrismaMigrations } from "@shepherdjerred/prisma-migrator";
import {
  resolveExperimentsMigrationsDir,
  runExperimentsSmoke,
} from "./smoke.ts";

if (process.argv.includes("--smoke")) {
  const clientRoot = Bun.env["EXPERIMENTS_CLIENT_ROOT"]?.trim();
  await runExperimentsSmoke(
    resolveExperimentsMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "experiments",
    migrationsDir: resolveExperimentsMigrationsDir(),
  });
} else {
  await runWithConsoleErrorReporting(async () => {
    await import("./bootstrap.ts");
  });
}
