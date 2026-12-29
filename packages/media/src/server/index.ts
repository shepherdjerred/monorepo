import { runCliPrismaMigrations } from "@shepherdjerred/prisma-migrator";
import { startMediaServer } from "./main.ts";
import { resolveMediaMigrationsDir, runMediaSmoke } from "./smoke.ts";

if (process.argv.includes("--smoke")) {
  const clientRoot = Bun.env["MEDIA_CLIENT_ROOT"]?.trim();
  await runMediaSmoke(
    resolveMediaMigrationsDir(),
    clientRoot !== undefined && clientRoot.length > 0 ? clientRoot : undefined,
  );
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "media",
    migrationsDir: resolveMediaMigrationsDir(),
  });
} else {
  await startMediaServer();
}
