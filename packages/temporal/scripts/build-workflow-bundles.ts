import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bundleWorkflowCode } from "@temporalio/worker";
import { temporalWorkflowTracingModulePath } from "@shepherdjerred/temporal-observability/interceptors";

const PACKAGE_ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_OUT_DIR = path.join(PACKAGE_ROOT, "dist");

const BUNDLE_TARGETS = [
  {
    name: "workflows",
    workflowsPath: path.join(PACKAGE_ROOT, "src/workflows/index.ts"),
    outputFile: "workflows-bundle.js",
  },
  {
    name: "delivery-workflows",
    workflowsPath: path.join(PACKAGE_ROOT, "src/workflows/delivery.ts"),
    outputFile: "delivery-workflows-bundle.js",
  },
] as const;

function resolveWorkflowInterceptorModules(): string[] {
  const workflowUiInterceptorPath = fileURLToPath(
    new URL(
      import.meta.resolve("@scout-for-lol/temporal/workflow-ui-interceptor"),
    ),
  );
  const tracingInterceptorPath = temporalWorkflowTracingModulePath();
  const domainTaggingInterceptorPath = path.join(
    PACKAGE_ROOT,
    "src/lib/workflow-domain-interceptor.ts",
  );
  // Keep domain tagging after tracing modules so its span is active.
  return [
    workflowUiInterceptorPath,
    tracingInterceptorPath,
    domainTaggingInterceptorPath,
  ];
}

function formatBytes(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB (${String(bytes)} bytes)`;
}

async function main(): Promise<void> {
  const outDir =
    Bun.env["TEMPORAL_WORKFLOW_BUNDLE_DIR"] !== undefined &&
    Bun.env["TEMPORAL_WORKFLOW_BUNDLE_DIR"].length > 0
      ? path.resolve(Bun.env["TEMPORAL_WORKFLOW_BUNDLE_DIR"])
      : DEFAULT_OUT_DIR;

  await mkdir(outDir, { recursive: true });
  const workflowInterceptorModules = resolveWorkflowInterceptorModules();

  for (const target of BUNDLE_TARGETS) {
    const startedAt = performance.now();
    const { code } = await bundleWorkflowCode({
      workflowsPath: target.workflowsPath,
      workflowInterceptorModules,
    });
    const outputPath = path.join(outDir, target.outputFile);
    await Bun.write(outputPath, code);
    const elapsedMs = Math.round(performance.now() - startedAt);
    const sizeBytes = Buffer.byteLength(code, "utf8");
    console.error(
      `[build-workflow-bundles] ${target.name} -> ${outputPath} (${formatBytes(sizeBytes)}, ${String(elapsedMs)}ms)`,
    );
  }
}

if (import.meta.main) {
  await main();
}
