import path from "node:path";
import { fileURLToPath } from "node:url";
import { VersioningBehavior } from "@temporalio/common";
import { activityDrainMs } from "@shepherdjerred/ops-model/temporal/worker-drain.ts";
import { Worker } from "@temporalio/worker";
import type { NativeConnection } from "@temporalio/worker";
import type {
  createTemporalWorkerTracing,
  TemporalWorkflowSpanContext,
} from "@shepherdjerred/temporal-observability/interceptors";
import type { TemporalNamespace } from "./shared/infra/temporal-namespace.ts";
import { WORKFLOW_TASK_POLLER_BEHAVIOR } from "./shared/infra/worker-options.ts";
import type { TemporalBootstrap } from "./shared/infra/temporal-bootstrap.ts";
import type { QueueWorkerDefinition } from "./worker-config.ts";
import { activityErrorInterceptor } from "./observability/activity-errors.ts";
import { gatewayDenialInterceptor } from "./lib/agent-runner/errors.ts";
import {
  slotWatchdog,
  type SlotWatchdog,
} from "./observability/watchdog/slot-watchdog.ts";

type TemporalWorkerTracing = ReturnType<typeof createTemporalWorkerTracing>;

const DEFAULT_WORKFLOW_BUNDLE_DIR = fileURLToPath(
  new URL("../dist", import.meta.url),
);

/**
 * Prebuilt workflow bundles always include the OpenTelemetry workflow
 * interceptor. When call-graph tracing is disabled at runtime (e.g.
 * delivery-workflows or feature-flagged off), register a no-op `exporter` sink
 * so Temporal does not log unregistered-sink errors on every activation.
 */
const NOOP_WORKFLOW_EXPORTER_SINK: TemporalWorkflowSpanContext = {
  exporter: {
    export: {
      callDuringReplay: false,
      fn() {
        // Intentionally drop workflow spans when call-graph tracing is off.
      },
    },
  },
};

export async function resolvePrebuiltWorkflowBundlePath(
  role: QueueWorkerDefinition["role"],
  bundleDir?: string,
): Promise<string | undefined> {
  const configuredDir = bundleDir ?? Bun.env["TEMPORAL_WORKFLOW_BUNDLE_DIR"];
  const dir =
    configuredDir !== undefined && configuredDir.length > 0
      ? path.resolve(configuredDir)
      : DEFAULT_WORKFLOW_BUNDLE_DIR;
  const filename =
    role === "delivery-workflows"
      ? "delivery-workflows-bundle.js"
      : "workflows-bundle.js";
  const candidatePath = path.join(dir, filename);
  return (await Bun.file(candidatePath).exists()) ? candidatePath : undefined;
}

export type CreateQueueWorkerOptions = {
  readonly connection: NativeConnection;
  readonly workflowsPath: string;
  readonly workflowUiInterceptorPath: string;
  readonly domainTaggingInterceptorPath: string;
  readonly bootstrap: TemporalBootstrap;
  readonly temporalTracing: TemporalWorkerTracing | undefined;
  readonly slotWatchdog?: SlotWatchdog;
  readonly workflowBundleDir?: string;
};

function buildWorkflowCodeOptions(
  definition: QueueWorkerDefinition,
  options: CreateQueueWorkerOptions,
  prebuiltBundlePath: string | undefined,
) {
  if (prebuiltBundlePath !== undefined) {
    return {
      workflowBundle: { codePath: prebuiltBundlePath },
      sinks: options.temporalTracing?.sinks ?? NOOP_WORKFLOW_EXPORTER_SINK,
    };
  }
  return {
    workflowsPath:
      definition.role === "delivery-workflows"
        ? new URL("workflows/delivery.ts", import.meta.url).pathname
        : options.workflowsPath,
    interceptors: {
      // Keep domain tagging after tracing modules so its span is active.
      workflowModules: [
        options.workflowUiInterceptorPath,
        ...(options.temporalTracing?.workflowModules ?? []),
        options.domainTaggingInterceptorPath,
      ],
    },
    ...(options.temporalTracing === undefined
      ? {}
      : { sinks: options.temporalTracing.sinks }),
  };
}

export async function createQueueWorker(
  definition: QueueWorkerDefinition,
  options: CreateQueueWorkerOptions,
  namespace: TemporalNamespace,
): Promise<Worker> {
  const { connection, bootstrap, temporalTracing, workflowBundleDir } = options;
  if (definition.kind === "workflow") {
    const prebuiltBundlePath = await resolvePrebuiltWorkflowBundlePath(
      definition.role,
      workflowBundleDir,
    );
    return await Worker.create({
      connection,
      namespace,
      ...buildWorkflowCodeOptions(definition, options, prebuiltBundlePath),
      workflowTaskPollerBehavior: WORKFLOW_TASK_POLLER_BEHAVIOR,
      taskQueue: definition.taskQueue,
      ...(bootstrap.workerDeployment === undefined ||
      definition.role === "delivery-workflows"
        ? {}
        : {
            workerDeploymentOptions: {
              version: bootstrap.workerDeployment,
              useWorkerVersioning: true,
              defaultVersioningBehavior: VersioningBehavior.AUTO_UPGRADE,
            },
          }),
      ...(definition.maxConcurrentWorkflowTaskExecutions === undefined
        ? {}
        : {
            maxConcurrentWorkflowTaskExecutions:
              definition.maxConcurrentWorkflowTaskExecutions,
          }),
    });
  }
  const watchdog = options.slotWatchdog ?? slotWatchdog;
  const slotWatchdogInterceptor = watchdog.registerWorker({
    workerRole: definition.role,
    taskQueue: definition.taskQueue,
    maxConcurrent: definition.maxConcurrentActivityTaskExecutions ?? 0,
  });
  return await Worker.create({
    connection,
    namespace,
    activities: definition.activities,
    shutdownGraceTime: activityDrainMs(definition.role),
    taskQueue: definition.taskQueue,
    interceptors: {
      activity: [
        slotWatchdogInterceptor,
        activityErrorInterceptor,
        gatewayDenialInterceptor,
        ...(temporalTracing?.activity ?? []),
      ],
    },
    ...(definition.maxConcurrentActivityTaskExecutions === undefined
      ? {}
      : {
          maxConcurrentActivityTaskExecutions:
            definition.maxConcurrentActivityTaskExecutions,
        }),
  });
}
