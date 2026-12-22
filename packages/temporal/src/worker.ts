import { Client, Connection } from "@temporalio/client";
import { z } from "zod/v4";
import * as Sentry from "@sentry/bun";
import { sanitizeWorkerError } from "#observability/sanitize-error.ts";
import { bugsinkServerOptions } from "@shepherdjerred/bugsink-config/server";
import { sanitizeHttpCredentialBreadcrumb } from "./observability/http-credentials.ts";
import { DefaultLogger, NativeConnection, Runtime } from "@temporalio/worker";
import type { Worker } from "@temporalio/worker";
import { registerSchedules } from "./schedules/register-schedules.ts";
import { reconcileSchedulesWhenReady } from "./schedules/reconciliation/retry-schedule-startup.ts";
import {
  startHttpServers,
  type EventBridgeHandle,
} from "./event-bridge/index.ts";
import { startEventBridgeSupervisor } from "./event-bridge/supervisor.ts";
import { initializeTracing, shutdownTracing } from "./observability/tracing.ts";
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
  workerRoleRunsAgent,
} from "./shared/infra/worker-role.ts";
import {
  parseTemporalBootstrap,
  requireWorkerDeployment,
  type TemporalBootstrap,
} from "./shared/infra/temporal-bootstrap.ts";
import { getWorkerRoleContract } from "./worker-config.ts";
import { closeMediaActivityRuntimes } from "./activities/media.ts";
import {
  executionDomainForTaskQueues,
  parseTemporalBootstrapMetadata,
} from "./shared/execution-metadata.ts";
import { ExecutionMetadataClientInterceptor } from "./lib/execution-metadata-client-interceptor.ts";
import {
  createTemporalClientTracingInterceptor,
  createTemporalWorkerTracing,
} from "@shepherdjerred/temporal-observability/interceptors";
import { createValidatedWorkflowSpanSink } from "@shepherdjerred/temporal-observability/workflow-span-sink";
import { sanitizeTemporalLogFields } from "@shepherdjerred/temporal-observability/log-fields";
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
import { prepareAgentChatRuntimeRoot } from "./activities/agent/chat/runtime-root.ts";
import { connectTemporalWhenReady } from "./lib/temporal-startup-connection.ts";
import { createShutdownSafeGrpcRetryInterceptor } from "./lib/grpc-retry-shutdown.ts";
import { createWorkerShutdown } from "./lib/worker-shutdown.ts";
import { exitAfterDrain } from "./lib/worker-exit.ts";

const DEFAULT_ADDRESS = "temporal-server.temporal.svc.cluster.local:7233";
const DEFAULT_METRICS_ADDRESS = "0.0.0.0:9464";

function installRuntime(role: WorkerRole, bootstrap: TemporalBootstrap): void {
  const metricsAddress =
    Bun.env["TEMPORAL_METRICS_ADDRESS"] ?? DEFAULT_METRICS_ADDRESS;

  Runtime.install({
    logger: new DefaultLogger("INFO", (entry) => {
      const level =
        entry.level === "ERROR"
          ? "error"
          : entry.level === "WARN"
            ? "warning"
            : "info";
      jsonLog(level, entry.message, {
        sdk: "temporal",
        sdkLevel: entry.level,
        ...sanitizeTemporalLogFields(entry.meta),
      });
    }),
    telemetryOptions: {
      logging: {
        forward: {},
        filter: { core: "INFO", other: "WARN" },
      },
      metrics: {
        metricPrefix: "temporal_worker_",
        // The SDK already emits `namespace` and `task_queue` as per-metric
        // labels. Re-declaring them in globalTags produces duplicate label
        // names on each series, which Prometheus rejects with
        // `label name "task_queue" is not unique: invalid sample` and the
        // scrape target reports `up=0`. Keep globalTags to labels the SDK
        // does NOT emit on its own.
        globalTags: {
          worker: `temporal-worker-${role}`,
          worker_role: role,
          temporal_namespace: bootstrap.namespace,
          ...(bootstrap.workerDeployment === undefined
            ? {}
            : {
                worker_deployment_name:
                  bootstrap.workerDeployment.deploymentName,
                worker_build_id: bootstrap.workerDeployment.buildId,
              }),
        },
        prometheus: {
          bindAddress: metricsAddress,
          countersTotalSuffix: true,
          unitSuffix: true,
          useSecondsForDurations: true,
        },
      },
    },
  });

  jsonLog("info", "Temporal runtime metrics enabled", { metricsAddress });
}

function initializeBugsink(): void {
  const dsn = Bun.env["BUGSINK_DSN"];
  if (dsn === undefined || dsn === "") {
    return;
  }

  Sentry.init({
    ...bugsinkServerOptions({
      dsn,
      environment: Bun.env["ENVIRONMENT"] ?? "production",
      release: Bun.env["VERSION"],
    }),
    beforeBreadcrumb: sanitizeHttpCredentialBreadcrumb,
    // Worker code reports explicit failures; avoid automatic duplicate capture.
    defaultIntegrations: false,
    beforeSend: sanitizeWorkerError,
    // The Sentry SDK would otherwise call setGlobalTracerProvider/Propagator/ContextManager
    // before initializeTracing() runs, which makes our NodeSDK.start() collide
    // with the duplicate-registration check and silently fall back to a no-op
    // tracer — no spans reach Tempo. The Sentry SDK stays for errors via captureException;
    // performance traces go to Tempo only.
    enableOpenTelemetrySetup: false,
  });
  jsonLog("info", "Bugsink initialized");
}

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
  const tracingRuntime = initializeTracing({
    domain: executionDomainForTaskQueues(taskQueues),
    environment: bootstrapMetadata.environment,
    namespace,
    taskQueue: taskQueues.join(","),
    workerRole: role,
  });
  if (callGraphTracing && tracingRuntime === undefined) {
    throw new Error(
      "temporal-call-graph-tracing requires TELEMETRY_ENABLED=true",
    );
  }
  const temporalTracing =
    callGraphTracing && tracingRuntime !== undefined
      ? createTemporalWorkerTracing({
          exporter: createValidatedWorkflowSpanSink(
            tracingRuntime.processor,
            tracingRuntime.resource,
          ),
        })
      : undefined;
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

function shouldReconcileSchedules(options: StartRoleServicesOptions): boolean {
  return options.scheduleReconciliation !== "disabled";
}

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
  ) {
    return {};
  }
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
  const shouldReconcile = shouldReconcileSchedules(options);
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

// Local development and a manual `docker build` without --build-arg GIT_SHA
// (which bakes the Dockerfile's ARG GIT_SHA=unknown default) can leave the
// bootstrap metadata unset or "unknown".
// ReleaseCommitSchema requires an exact 40-character hex SHA and
// ExecutionEnvironmentSchema has no default of its own, so without this the
// worker throws in parseTemporalBootstrapMetadata before it ever connects.
// Kubernetes deployments always set both explicitly, so this never masks a
// real deploy-config bug — only the two local paths above.
function localBootstrapEnvironment(value: string | undefined = "dev"): string {
  return value;
}

function localReleaseCommit(value: string | undefined): string {
  return value === undefined || value === "unknown"
    ? "0000000000000000000000000000000000000000"
    : value;
}

async function main(): Promise<void> {
  initializeBugsink();
  const role = parseWorkerRole(Bun.env["TEMPORAL_WORKER_ROLE"]);
  if (workerRoleRunsAgent(role)) {
    await prepareAgentChatRuntimeRoot();
  }
  const bootstrap = parseTemporalBootstrap(Bun.env);
  const roleContract = getWorkerRoleContract(role);
  const namespace = parseTemporalNamespace(Bun.env["TEMPORAL_NAMESPACE"]);
  assertCentralWorkerNamespace(role, namespace);
  if (role === "workflows") {
    requireWorkerDeployment(bootstrap);
  }
  const bootstrapMetadata = parseTemporalBootstrapMetadata(
    localBootstrapEnvironment(Bun.env["ENVIRONMENT"]),
    localReleaseCommit(Bun.env["GIT_SHA"]),
  );
  installRuntime(role, bootstrap);
  const { callGraphTracing, temporalTracing } = await initializeTemporalTracing(
    role,
    roleContract,
    namespace,
    bootstrapMetadata,
  );
  // Boot-time-only, resolved once here rather than re-queried per call:
  // client.ts's createTemporalClient() (used by Activities that start other
  // workflows, e.g. deliverAgentTaskReport) reads this so its client carries
  // the same tracing interceptor decision as this process's own Worker,
  // instead of silently never tracing the workflows it starts.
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

  const workflowsPath = new URL("workflows/index.ts", import.meta.url).pathname;
  const workflowUiInterceptorPath = new URL(
    import.meta.resolve("@scout-for-lol/temporal/workflow-ui-interceptor"),
  ).pathname;
  const domainTaggingInterceptorPath = new URL(
    "lib/workflow-domain-interceptor.ts",
    import.meta.url,
  ).pathname;
  const workerOptions = {
    connection,
    workflowsPath,
    workflowUiInterceptorPath,
    domainTaggingInterceptorPath,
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
  let finishControlLifecycle: (() => void) | undefined;
  const controlLifecycle = new Promise<void>((resolve) => {
    finishControlLifecycle = resolve;
  });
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
    afterDrain: () => {
      exitAfterDrain({
        onForcedExit: (fields) => {
          jsonLog(
            "warning",
            "Worker did not exit after its drain completed; forcing exit",
            fields,
          );
        },
      });
    },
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
      finishControlLifecycle?.();
    }
  };

  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });

  if (roleContract.restoresDiscordArchiveMetrics) {
    void restoreDiscordArchiveMetricsAfterWorkerStart(() => shutdownStarted);
  }
  if (workerRuns.length === 0) {
    await controlLifecycle;
  } else {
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

void (async () => {
  try {
    await main();
  } catch (error: unknown) {
    Sentry.captureException(error);
    await Sentry.flush(2000);
    jsonLog("error", "Worker failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exit(1);
  }
})();
