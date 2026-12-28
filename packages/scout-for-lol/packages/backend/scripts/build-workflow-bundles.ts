import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundleWorkflowCode } from "@temporalio/worker";
import { temporalWorkflowTracingModulePath } from "@shepherdjerred/temporal-observability/interceptors";

async function buildScoutWorkflowBundle(): Promise<void> {
  const pkgRoot = fileURLToPath(new URL("..", import.meta.url));
  const envDir = Bun.env["TEMPORAL_WORKFLOW_BUNDLE_DIR"];
  const outputDir =
    envDir !== undefined && envDir.length > 0
      ? path.resolve(envDir)
      : path.join(pkgRoot, "dist");
  await mkdir(outputDir, { recursive: true });

  const startedAt = performance.now();
  const { code } = await bundleWorkflowCode({
    workflowsPath: fileURLToPath(
      new URL(import.meta.resolve("@scout-for-lol/temporal/workflows")),
    ),
    workflowInterceptorModules: [
      fileURLToPath(
        new URL(
          import.meta
            .resolve("@scout-for-lol/temporal/workflow-ui-interceptor"),
        ),
      ),
      temporalWorkflowTracingModulePath(),
    ],
  });
  const outputPath = path.join(outputDir, "workflows-bundle.js");
  await Bun.write(outputPath, code);
  const bytes = Buffer.byteLength(code, "utf8");
  const mib = (bytes / (1024 * 1024)).toFixed(2);
  const elapsedMs = Math.round(performance.now() - startedAt);
  console.error(
    `[scout:build-workflow-bundles] ${outputPath} (${mib} MiB, ${String(bytes)} bytes, ${String(elapsedMs)}ms)`,
  );
}

if (import.meta.main) {
  await buildScoutWorkflowBundle();
}
