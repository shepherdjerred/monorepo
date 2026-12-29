import path from "node:path";
import { NativeConnection, Runtime, Worker } from "@temporalio/worker";
import {
  initializeCallGraphTracing,
  shutdownCallGraphTracing,
} from "./config/call-graph-tracing.ts";
import { connectTemporalWhenReady } from "./lib/temporal-startup-connection.ts";
import { keepEnvironmentPrivate } from "./lib/worker-environment/guard.ts";
import {
  createWorkerTracingRuntime,
  installWorkerSignalHandlers,
  runWorkerEntrypoint,
  scheduleForcedExitAfterDrain,
} from "./lib/worker-runtime/lifecycle.ts";
import { installTemporalRuntime } from "./lib/worker-runtime/temporal-runtime.ts";
import {
  createWorkflowQueueWorker,
  resolvePrebuiltWorkflowBundlePath,
} from "./lib/worker-runtime/workflow-worker-factory.ts";
import { createWorkerShutdown } from "./lib/worker-shutdown.ts";
import { initializeErrorReporting } from "./observability/error-reporting/initialize.ts";
import { log as jsonLog } from "./observability/log.ts";
import {
  startMetricsServer,
  stopMetricsServer,
} from "./observability/metrics.ts";
import { shutdownTracing } from "./observability/tracing.ts";
import { slotWatchdog } from "./observability/watchdog/slot-watchdog.ts";
import { parseTemporalBootstrapMetadata } from "./shared/execution-metadata.ts";
import {
  parseTemporalBootstrap,
  requireWorkerDeployment,
} from "./shared/infra/temporal-bootstrap.ts";
import { parseTemporalNamespace } from "./shared/infra/temporal-namespace.ts";
import {
  assertCentralWorkerNamespace,
  workerNamespaces,
} from "./shared/infra/worker-namespaces.ts";
import {
  getWorkflowWorkerDefinition,
  parseWorkflowWorkerRole,
} from "./shared/infra/workflow-worker-definitions.ts";

const DEFAULT_ADDRESS = "temporal-server.temporal.svc.cluster.local:7233";

function resolveBundleDir(): string {
  const configured = Bun.env["TEMPORAL_WORKFLOW_BUNDLE_DIR"];
  if (configured !== undefined && configured.length > 0) {
    return path.resolve(configured);
  }
  return path.resolve(process.cwd(), "dist");
}

async function runSmoke(): Promise<void> {
  if (
    typeof Worker.create !== "function" ||
    typeof NativeConnection.connect !== "function" ||
    typeof Runtime.install !== "function"
  ) {
    throw new TypeError("Temporal worker SDK bindings failed to load");
  }
  const configuredDir = Bun.env["TEMPORAL_WORKFLOW_BUNDLE_DIR"];
  const bundles: Record<string, string> = {};
  if (configuredDir !== undefined && configuredDir.length > 0) {
    for (const role of ["workflows", "delivery-workflows"] as const) {
      const bundlePath = await resolvePrebuiltWorkflowBundlePath(
        role,
        configuredDir,
      );
      if (bundlePath === undefined) {
        throw new Error(
          `Missing prebuilt workflow bundle for ${role} in ${configuredDir}`,
        );
      }
      if (Bun.file(bundlePath).size === 0) {
        throw new Error(`Empty prebuilt workflow bundle: ${bundlePath}`);
      }
      bundles[role] = bundlePath;
    }
  }
  jsonLog("info", "Workflow worker AOT smoke passed", { bundles });
}

async function main(): Promise<void> {
  if (process.argv.includes("--smoke")) {
    await runSmoke();
    return;
  }

  const role = parseWorkflowWorkerRole(Bun.env["TEMPORAL_WORKER_ROLE"]);
  const namespace = parseTemporalNamespace(Bun.env["TEMPORAL_NAMESPACE"]);
  keepEnvironmentPrivate(role, namespace);

  initializeErrorReporting();
  const bootstrap = parseTemporalBootstrap(Bun.env);
  const definition = getWorkflowWorkerDefinition(role);
  assertCentralWorkerNamespace(role, namespace);
  if (role === "workflows") requireWorkerDeployment(bootstrap);

  const workflowBundleDir = resolveBundleDir();
  const prebuiltBundlePath = await resolvePrebuiltWorkflowBundlePath(
    role,
    workflowBundleDir,
  );
  if (prebuiltBundlePath === undefined) {
    throw new Error(
      `AOT workflow worker requires a prebuilt bundle for role ${role} in ${workflowBundleDir}`,
    );
  }

  const gitSha = Bun.env["GIT_SHA"];
  const bootstrapMetadata = parseTemporalBootstrapMetadata(
    Bun.env["ENVIRONMENT"] ?? "dev",
    gitSha === undefined || gitSha === "unknown"
      ? "0000000000000000000000000000000000000000"
      : gitSha,
  );

  installTemporalRuntime(role, bootstrap);
  const callGraphTracing =
    role === "delivery-workflows"
      ? false
      : await initializeCallGraphTracing({
          environment: bootstrapMetadata.environment,
          workerRole: role,
        });
  const temporalTracing = createWorkerTracingRuntime({
    callGraphTracing,
    environment: bootstrapMetadata.environment,
    namespace,
    role,
    taskQueues: [definition.taskQueue],
  });

  const address = Bun.env["TEMPORAL_ADDRESS"] ?? DEFAULT_ADDRESS;
  jsonLog("info", "Connecting to Temporal server", {
    address,
    role,
    namespace,
    workflowBundlePath: prebuiltBundlePath,
    runtime: "aot",
  });

  const connection = await connectTemporalWhenReady({
    target: "worker",
    address,
    connect: () => NativeConnection.connect({ address }),
  });

  const workers: Worker[] = [];
  const namespaces = workerNamespaces({
    queueRole: definition.role,
    taskQueue: definition.taskQueue,
    activeNamespace: namespace,
  });
  for (const workerNamespace of namespaces) {
    workers.push(
      await createWorkflowQueueWorker(
        definition,
        {
          connection,
          bootstrap,
          temporalTracing,
          workflowBundleDir,
        },
        workerNamespace,
      ),
    );
    jsonLog("info", "Worker created", {
      namespace: workerNamespace,
      workerKind: definition.kind,
      queueRole: definition.role,
      taskQueue: definition.taskQueue,
      maxConcurrentWorkflowTaskExecutions:
        definition.maxConcurrentWorkflowTaskExecutions,
    });
  }

  startMetricsServer(() => slotWatchdog.healthzResponse());

  let shutdownStarted = false;
  const workerRuns = workers.map((roleWorker) => roleWorker.run());
  const drain = createWorkerShutdown({
    workers,
    runs: workerRuns,
    closeIngress: () => Promise.resolve(),
    closeResources: async () => {
      await stopMetricsServer();
    },
    closeConnections: async () => {
      await connection.close();
    },
    afterDrain: scheduleForcedExitAfterDrain,
    closeTracing: shutdownTracing,
    closeCallGraph: shutdownCallGraphTracing,
  });

  const shutdown = async (signal: string): Promise<void> => {
    if (!shutdownStarted) {
      shutdownStarted = true;
      jsonLog("info", "Shutting down worker", { signal });
    }
    await drain();
  };

  installWorkerSignalHandlers(shutdown);

  try {
    await Promise.all(workerRuns);
  } finally {
    await shutdown("worker runs settled");
  }
}

runWorkerEntrypoint(main);
