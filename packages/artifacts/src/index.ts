import * as Sentry from "@sentry/bun";
import { reportingOptionsFromEnv } from "@shepherdjerred/bugsink-config/server";
import { runCliPrismaMigrations } from "@shepherdjerred/prisma-migrator";
import { resolveArtifactsMigrationsDir, runArtifactsSmoke } from "./smoke.ts";

if (process.argv.includes("--smoke")) {
  const clientRoot = Bun.env["ARTIFACTS_CLIENT_ROOT"]?.trim();
  const bridgePath = Bun.env["ARTIFACTS_BRIDGE_PATH"]?.trim();
  const viewerDir = Bun.env["ARTIFACTS_VIEWER_DIR"]?.trim();
  await runArtifactsSmoke(resolveArtifactsMigrationsDir(), {
    clientRoot:
      clientRoot !== undefined && clientRoot.length > 0
        ? clientRoot
        : undefined,
    bridgePath:
      bridgePath !== undefined && bridgePath.length > 0
        ? bridgePath
        : undefined,
    viewerDir:
      viewerDir !== undefined && viewerDir.length > 0 ? viewerDir : undefined,
  });
} else if (process.argv.includes("--migrate")) {
  await runCliPrismaMigrations({
    serviceName: "artifacts",
    migrationsDir: resolveArtifactsMigrationsDir(),
  });
} else {
  Sentry.init(reportingOptionsFromEnv());
  await import("./main.ts");
}
