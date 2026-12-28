import { runCliPrismaMigrations } from "@shepherdjerred/prisma-migrator";
import { resolveErrorsMigrationsDir, runErrorsSmoke } from "#server/smoke.ts";

if (process.argv.includes("--smoke")) {
  const clientRoot = Bun.env["ERRORS_CLIENT_ROOT"]?.trim();
  await runErrorsSmoke(
    resolveErrorsMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "errors",
    migrationsDir: resolveErrorsMigrationsDir(),
  });
} else {
  await import("#server/main.ts");
}
