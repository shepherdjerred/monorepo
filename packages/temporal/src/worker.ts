import "./lib/worker-environment/start.ts";
import "@shepherdjerred/llm-runtime/take-workload-keys";
import { Client, Connection } from "@temporalio/client";
import { z } from "zod/v4";
import { access, constants } from "node:fs/promises";
import { NativeConnection, Runtime, Worker } from "@temporalio/worker";
import { registerSchedules } from "./schedules/register-schedules.ts";
import { reconcileSchedulesWhenReady } from "./schedules/reconciliation/retry-schedule-startup.ts";
import {
  startHttpServers,
  type EventBridgeHandle,
} from "./event-bridge/index.ts";
import { startEventBridgeSupervisor } from "./event-bridge/supervisor.ts";
import { initializeErrorReporting } from "./observability/error-reporting/initialize.ts";
import { shutdownTracing } from "./observability/tracing.ts";
import {
  startMetricsServer,
  stopMetricsServer,
} from "./observability/metrics.ts";
import { slotWatchdog } from "./observability/watchdog/slot-watchdog.ts";
// Emit worker boot logs to stdout and the tracing provider when enabled.
import { log as jsonLog } from "./observability/log.ts";
import {
  parseWorkerRole,
  type WorkerRole,
} from "./shared/infra/worker-role.ts";
import {
  parseTemporalBootstrap,
  requireWorkerDeployment,
} from "./shared/infra/temporal-bootstrap.ts";
import { getWorkerRoleContract } from "./worker-config.ts";
import { infraActivities as infra } from "./activities/index.ts";
import { closeMediaActivityRuntimes } from "./activities/media.ts";
import { parseTemporalBootstrapMetadata } from "./shared/execution-metadata.ts";
import { ExecutionMetadataClientInterceptor } from "./lib/execution-metadata-client-interceptor.ts";
import { createTemporalClientTracingInterceptor } from "@shepherdjerred/temporal-observability/interceptors";
import { installTemporalRuntime } from "./lib/worker-runtime/temporal-runtime.ts";
import {
  createWorkerTracingRuntime,
  installWorkerSignalHandlers,
  runWorkerEntrypoint,
  scheduleForcedExitAfterDrain,
} from "./lib/worker-runtime/lifecycle.ts";
import {
  initializeCallGraphTracing,
  shutdownCallGraphTracing,
} from "./config/call-graph-tracing.ts";
import {
  parseTemporalNamespace,
  type TemporalNamespace,
} from "./shared/infra/temporal-namespace.ts";
import {
  assertCentralWorkerNamespace,
  workerNamespaces,
} from "./shared/infra/worker-namespaces.ts";
import {
  parseScheduleReconciliationMode,
  type ScheduleReconciliationMode,
} from "./shared/schedule-reconciliation.ts";
import { createQueueWorker } from "./worker-factory.ts";
import { restoreDiscordArchiveMetricsAfterWorkerStart } from "./observability/restore-startup-metrics.ts";
import { cleanupOrphanedBotCloneTempDirs } from "./activities/bot-clone.ts";
import { connectTemporalWhenReady } from "./lib/temporal-startup-connection.ts";
import { createShutdownSafeGrpcRetryInterceptor } from "./lib/grpc-retry-shutdown.ts";
import { createWorkerShutdown } from "./lib/worker-shutdown.ts";
import { codexLauncherPath } from "./lib/agent-runner/codex-launcher.ts";

const DEFAULT_ADDRESS = "temporal-server.temporal.svc.cluster.local:7233";

async function initializeTemporalTracing(
  role: WorkerRole,
  roleContract: ReturnType<typeof getWorkerRoleContract>,
  namespace: string,
  bootstrapMetadata: ReturnType<typeof parseTemporalBootstrapMetadata>,
) {
  const taskQueues = roleContract.workers.map((worker) => worker.taskQueue);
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
    taskQueues,
  });
  return { callGraphTracing, temporalTracing };
}

type StartRoleServicesOptions = {
  readonly address: string;
  readonly bootstrapMetadata: ReturnType<typeof parseTemporalBootstrapMetadata>;
  readonly callGraphTracing: boolean;
  readonly namespace: TemporalNamespace;
  readonly scheduleReconciliation: ScheduleReconciliationMode;
  readonly roleContract: ReturnType<typeof getWorkerRoleContract>;
};

async function registerGatewaySchedules(
  options: StartRoleServicesOptions,
  connection: Connection,
): Promise<void> {
  const scheduleNamespaces: readonly TemporalNamespace[] =
    options.namespace === "prod" ? ["prod", "beta"] : [options.namespace];
  for (const scheduleNamespace of scheduleNamespaces) {
    const scheduleClient = new Client({
      connection,
      namespace: scheduleNamespace,
      interceptors: {
        workflow: [
          new ExecutionMetadataClientInterceptor(options.bootstrapMetadata),
          ...(options.callGraphTracing
            ? [createTemporalClientTracingInterceptor()]
            : []),
        ],
      },
    });
    await reconcileSchedulesWhenReady({
      namespace: scheduleNamespace,
      reconcile: () =>
        registerSchedules(scheduleClient, {
          bootstrap: options.bootstrapMetadata,
          namespace: scheduleNamespace,
          validateLocalEnvironment:
            options.roleContract.validatesScheduleEnvironmentLocally,
        }),
    });
    jsonLog("info", "Schedules registered", {
      namespace: scheduleNamespace,
    });
  }
}

async function startRoleServices(options: StartRoleServicesOptions): Promise<{
  readonly closeClientConnection?: () => Promise<void>;
  readonly eventBridge?: EventBridgeHandle;
  readonly httpServers?: EventBridgeHandle;
}> {
  if (
    !options.roleContract.runsGateway &&
    !options.roleContract.runsEventBridge
  )
    return {};
  const grpcRetry = createShutdownSafeGrpcRetryInterceptor();
  const clientConnection = await connectTemporalWhenReady({
    target: "client",
    address: options.address,
    connect: () =>
      Connection.connect({
        address: options.address,
        interceptors: [grpcRetry.interceptor],
      }),
  });
  const client = new Client({
    connection: clientConnection,
    namespace: options.namespace,
    interceptors: {
      workflow: [
        new ExecutionMetadataClientInterceptor(options.bootstrapMetadata),
        ...(options.callGraphTracing
          ? [createTemporalClientTracingInterceptor()]
          : []),
      ],
    },
  });
  const shouldReconcile = options.scheduleReconciliation !== "disabled";
  let httpServers: EventBridgeHandle | undefined;
  if (shouldReconcile && options.roleContract.runsGateway) {
    await registerGatewaySchedules(options, clientConnection);
    httpServers = startHttpServers(client);
  } else if (options.roleContract.runsGateway) {
    jsonLog("info", "Schedule reconciliation disabled", {
      namespace: options.namespace,
    });
    httpServers = startHttpServers(client);
  }
  return {
    closeClientConnection: async () => {
      grpcRetry.close();
      await clientConnection.close();
    },
    ...(httpServers === undefined ? {} : { httpServers }),
    ...(options.roleContract.runsEventBridge
      ? { eventBridge: startEventBridgeSupervisor(client) }
      : {}),
  };
}

async function runSmoke(): Promise<void> {
  if (
    typeof Client !== "function" ||
    typeof Worker.create !== "function" ||
    typeof NativeConnection.connect !== "function" ||
    typeof Runtime.install !== "function" ||
    typeof Connection.connect !== "function"
  )
    throw new TypeError("Temporal worker SDK bindings failed to load");
  const control = getWorkerRoleContract("control");
  const total = getWorkerRoleContract("all").workers.length;
  if (total === 0 || !control.runsGateway)
    throw new Error("Temporal worker role contracts failed to initialize");
  // Exercise the bundled calendar without preparing or publishing any notices.
  const due = await infra.planStormSeasonalAnnouncements("2027-01-01");
  if (process.argv.includes("--check-codex-launcher")) {
    await access(await codexLauncherPath(), constants.X_OK);
    jsonLog("info", "Temporal worker Codex launcher smoke passed");
  }
  jsonLog("info", "Temporal worker AOT smoke passed", {
    controlRunsGateway: control.runsGateway,
    seasonalAnnouncements: due.length,
    totalWorkers: total,
  });
}

function resolveWorkflowPaths() {
  if (import.meta.url.startsWith("file:///$bunfs/"))
    return {
      workflowsPath: "/app/packages/temporal/src/workflows/index.ts",
      workflowUiInterceptorPath:
        "/app/packages/scout-for-lol/packages/temporal/src/workflow-ui-interceptor.ts",
      domainTaggingInterceptorPath:
        "/app/packages/temporal/src/lib/workflow-domain-interceptor.ts",
    };
  return {
    workflowsPath: new URL("workflows/index.ts", import.meta.url).pathname,
    workflowUiInterceptorPath: new URL(
      import.meta.resolve("@scout-for-lol/temporal/workflow-ui-interceptor"),
    ).pathname,
    domainTaggingInterceptorPath: new URL(
      "lib/workflow-domain-interceptor.ts",
      import.meta.url,
    ).pathname,
  };
}

async function main(): Promise<void> {
  if (process.argv.includes("--smoke")) {
    await runSmoke();
    return;
  }
  initializeErrorReporting();
  const role = parseWorkerRole(Bun.env["TEMPORAL_WORKER_ROLE"]);
  const removed = await cleanupOrphanedBotCloneTempDirs();
  if (removed.length > 0) {
    jsonLog("info", "Cleaned orphaned bot clone temp directories on startup", {
      role,
      count: removed.length,
    });
  }
  const bootstrap = parseTemporalBootstrap(Bun.env);
  const roleContract = getWorkerRoleContract(role);
  const namespace = parseTemporalNamespace(Bun.env["TEMPORAL_NAMESPACE"]);
  assertCentralWorkerNamespace(role, namespace);
  if (role === "workflows") requireWorkerDeployment(bootstrap);
  const gitSha = Bun.env["GIT_SHA"];
  const bootstrapMetadata = parseTemporalBootstrapMetadata(
    Bun.env["ENVIRONMENT"] ?? "dev",
    gitSha === undefined || gitSha === "unknown"
      ? "0000000000000000000000000000000000000000"
      : gitSha,
  );
  installTemporalRuntime(role, bootstrap);
  const { callGraphTracing, temporalTracing } = await initializeTemporalTracing(
    role,
    roleContract,
    namespace,
    bootstrapMetadata,
  );
  // Resolved once at boot so client.ts shares this process's tracing decision.
  Bun.env["TEMPORAL_CALL_GRAPH_TRACING"] = callGraphTracing ? "true" : "false";

  const address = Bun.env["TEMPORAL_ADDRESS"] ?? DEFAULT_ADDRESS;
  const scheduleReconciliation = parseScheduleReconciliationMode(
    Bun.env["TEMPORAL_SCHEDULE_RECONCILIATION"],
  );
  jsonLog("info", "Connecting to Temporal server", {
    address,
    role,
    namespace,
  });

  // /healthz starts after this; a long outage hits the startup probe (pod restart) before escalation.
  const connection = await connectTemporalWhenReady({
    target: "worker",
    address,
    connect: () => NativeConnection.connect({ address }),
  });

  const workerOptions = {
    connection,
    ...resolveWorkflowPaths(),
    bootstrap,
    temporalTracing,
    slotWatchdog,
  };
  const workers: Worker[] = [];
  for (const definition of roleContract.workers) {
    const namespaces = workerNamespaces({
      queueRole: definition.role,
      taskQueue: definition.taskQueue,
      activeNamespace: namespace,
    });
    for (const workerNamespace of namespaces) {
      workers.push(
        await createQueueWorker(definition, workerOptions, workerNamespace),
      );
      jsonLog("info", "Worker created", {
        namespace: workerNamespace,
        workerKind: definition.kind,
        queueRole: definition.role,
        taskQueue: definition.taskQueue,
        ...(definition.kind === "activity"
          ? {
              maxConcurrentActivityTaskExecutions:
                definition.maxConcurrentActivityTaskExecutions,
            }
          : {
              maxConcurrentWorkflowTaskExecutions:
                definition.maxConcurrentWorkflowTaskExecutions,
            }),
      });
    }
  }

  const { closeClientConnection, httpServers, eventBridge } =
    await startRoleServices({
      address,
      bootstrapMetadata,
      callGraphTracing,
      namespace,
      scheduleReconciliation,
      roleContract,
    });

  // The event-loop-backed health endpoint starts only after every worker in
  // this role has been created and all role-specific startup has completed.
  const promotionStatus = await startPromotionStatus(role);
  startMetricsServer(() => slotWatchdog.healthzResponse());

  let shutdownStarted = false;
  const controlLifecycle = Promise.withResolvers<undefined>();
  const workerRuns = workers.map((roleWorker) => roleWorker.run());
  const drain = createWorkerShutdown({
    workers,
    runs: workerRuns,
    closeIngress: async () => {
      await httpServers?.close();
      await eventBridge?.close();
    },
    closeResources: async () => {
      await closeMediaActivityRuntimes();
      await stopMetricsServer();
      await promotionStatus?.stop(true);
    },
    // Every Worker has stopped by now. An open NativeConnection keeps the SDK
    // runtime referenced, so the process would otherwise outlive its drain
    // until the kubelet's SIGKILL at the end of the termination grace.
    closeConnections: async () => {
      try {
        await connection.close();
      } finally {
        await closeClientConnection?.();
      }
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
    try {
      await drain();
    } finally {
      controlLifecycle.resolve(undefined);
    }
  };

  installWorkerSignalHandlers(shutdown);

  if (roleContract.restoresDiscordArchiveMetrics) {
    void restoreDiscordArchiveMetricsAfterWorkerStart(() => shutdownStarted);
  }
  if (workerRuns.length === 0) await controlLifecycle.promise;
  else {
    try {
      await Promise.all(workerRuns);
    } finally {
      await shutdown("worker runs settled");
    }
  }
}

async function startPromotionStatus(role: ReturnType<typeof parseWorkerRole>) {
  if (role !== "promotion") return;
  const { startPromotionStatusServer } =
    await import("./activities/promotion/control/status-server.ts");
  return startPromotionStatusServer(
    z.string().min(32).parse(Bun.env["OPS_INGEST_TOKEN"]),
  );
}

runWorkerEntrypoint(main);
