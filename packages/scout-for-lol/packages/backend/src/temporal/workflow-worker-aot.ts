import path from "node:path";
import { VersioningBehavior } from "@temporalio/common";
import {
  DefaultLogger,
  NativeConnection,
  Runtime,
  Worker,
} from "@temporalio/worker";
import { scoutTaskQueues } from "@scout-for-lol/temporal";
import type { TemporalWorkflowSpanContext } from "@shepherdjerred/temporal-observability/interceptors";
import { createLogger } from "#src/logger.ts";
import {
  initScoutWorkflowWorkerErrors,
  reportScoutWorkflowWorkerFailure,
} from "./error-reporting.ts";
import { parseScoutWorkflowWorkerConfiguration } from "./workflow-worker-config.ts";
import {
  resolvePrebuiltScoutWorkflowBundlePath,
  scoutPrebuiltWorkflowOptions,
} from "./workflow-bundle.ts";

const logger = createLogger("scout-workflow-worker");

export type ScoutWorkflowCodeOptions =
  | {
      readonly workflowBundle: { readonly codePath: string };
      readonly sinks: TemporalWorkflowSpanContext;
    }
  | {
      readonly workflowsPath: string;
    };

function structuredSdkLogger(): DefaultLogger {
  return new DefaultLogger("INFO", (entry) => {
    logger.info(entry.message, {
      sdkLevel: entry.level.toLowerCase(),
      ...(entry.meta === undefined ? {} : { temporal: entry.meta }),
    });
  });
}

function resolveBundleDir(): string {
  const configured = Bun.env["TEMPORAL_WORKFLOW_BUNDLE_DIR"];
  return path.resolve(
    configured !== undefined && configured.length > 0
      ? configured
      : path.join(process.cwd(), "dist"),
  );
}

async function runSmoke(): Promise<void> {
  const bindingsReady =
    typeof Worker.create === "function" &&
    typeof NativeConnection.connect === "function" &&
    typeof Runtime.install === "function";
  if (!bindingsReady) {
    throw new TypeError("Temporal worker SDK bindings failed to load");
  }
  const bundleDir = resolveBundleDir();
  const bundlePath = await resolvePrebuiltScoutWorkflowBundlePath(bundleDir);
  if (bundlePath === undefined) {
    throw new Error(`Missing prebuilt Scout workflow bundle in ${bundleDir}`);
  }
  const bytes = Bun.file(bundlePath).size;
  if (bytes === 0) {
    throw new Error(`Empty prebuilt Scout workflow bundle: ${bundlePath}`);
  }
  logger.info("Scout Workflow Worker AOT smoke passed", {
    bundlePath,
    bytes,
  });
}

export async function runScoutWorkflowWorker(options: {
  readonly resolveWorkflowCode: () => Promise<ScoutWorkflowCodeOptions>;
  readonly runtime: "aot" | "bun";
}): Promise<void> {
  const config = parseScoutWorkflowWorkerConfiguration(Bun.env);
  initScoutWorkflowWorkerErrors(Bun.env, config.stage);
  Runtime.install({
    logger: structuredSdkLogger(),
    telemetryOptions: {
      metrics: {
        metricPrefix: "temporal_worker_",
        globalTags: {
          worker: `scout-${config.stage}-workflows`,
          worker_role: "workflows",
          environment: config.stage,
          temporal_namespace: config.namespace,
          worker_deployment_name: config.deploymentName,
          worker_build_id: config.buildId,
        },
        prometheus: {
          bindAddress: config.metricsAddress,
          countersTotalSuffix: true,
          unitSuffix: true,
          useSecondsForDurations: true,
        },
      },
    },
  });

  const connection = await NativeConnection.connect({
    address: config.address,
  });
  try {
    const workflowCodeOptions = await options.resolveWorkflowCode();
    const worker = await Worker.create({
      connection,
      namespace: config.namespace,
      taskQueue: scoutTaskQueues(config.stage).workflow,
      workflowTaskPollerBehavior: {
        type: "simple-maximum",
        maximum: 10,
      },
      ...workflowCodeOptions,
      maxConcurrentWorkflowTaskExecutions: 4,
      workerDeploymentOptions: {
        version: {
          deploymentName: config.deploymentName,
          buildId: config.buildId,
        },
        useWorkerVersioning: true,
        defaultVersioningBehavior: VersioningBehavior.AUTO_UPGRADE,
      },
    });

    let shutdownRequested = false;
    const shutdown = (signal: "SIGINT" | "SIGTERM"): void => {
      if (shutdownRequested) return;
      shutdownRequested = true;
      logger.info("Scout Workflow Worker shutdown requested", { signal });
      worker.shutdown();
    };
    process.on("SIGINT", () => {
      shutdown("SIGINT");
    });
    process.on("SIGTERM", () => {
      shutdown("SIGTERM");
    });

    logger.info("Scout Workflow Worker started", {
      stage: config.stage,
      namespace: config.namespace,
      taskQueue: scoutTaskQueues(config.stage).workflow,
      deploymentName: config.deploymentName,
      buildId: config.buildId,
      runtime: options.runtime,
    });
    await worker.run();
  } finally {
    await connection.close();
  }
}

export async function runScoutWorkflowWorkerEntrypoint(
  entry: () => Promise<void>,
): Promise<void> {
  try {
    await entry();
  } catch (error: unknown) {
    initScoutWorkflowWorkerErrors(Bun.env);
    logger.error("Scout Workflow Worker failed", error);
    await reportScoutWorkflowWorkerFailure(error);
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  if (process.argv.includes("--smoke")) {
    await runSmoke();
    return;
  }
  await runScoutWorkflowWorker({
    runtime: "aot",
    resolveWorkflowCode: async () => {
      const bundleDir = resolveBundleDir();
      const prebuilt = await scoutPrebuiltWorkflowOptions(undefined, bundleDir);
      if (prebuilt === undefined) {
        throw new Error(
          `AOT Scout Workflow Worker requires a prebuilt bundle in ${bundleDir}`,
        );
      }
      return prebuilt;
    },
  });
}

if (import.meta.main) {
  await runScoutWorkflowWorkerEntrypoint(main);
}
