import { VersioningBehavior } from "@temporalio/common";
import { PROMOTION_ACTIVITY_DRAIN_MS } from "@shepherdjerred/ops-model/promotion/drain-policy.ts";
import { Worker } from "@temporalio/worker";
import type { NativeConnection } from "@temporalio/worker";
import type { createTemporalWorkerTracing } from "@shepherdjerred/temporal-observability/interceptors";
import type { TemporalNamespace } from "./shared/infra/temporal-namespace.ts";
import { WORKFLOW_TASK_POLLER_BEHAVIOR } from "./shared/infra/worker-options.ts";
import type { TemporalBootstrap } from "./shared/infra/temporal-bootstrap.ts";
import type { QueueWorkerDefinition } from "./worker-config.ts";
import { activityErrorInterceptor } from "./observability/activity-errors.ts";
import { gatewayDenialInterceptor } from "./lib/agent-runner/gateway-denial-interceptor.ts";
import {
  slotWatchdog,
  type SlotWatchdog,
} from "./observability/watchdog/slot-watchdog.ts";

type TemporalWorkerTracing = ReturnType<typeof createTemporalWorkerTracing>;

export type CreateQueueWorkerOptions = {
  readonly connection: NativeConnection;
  readonly workflowsPath: string;
  readonly workflowUiInterceptorPath: string;
  readonly domainTaggingInterceptorPath: string;
  readonly bootstrap: TemporalBootstrap;
  readonly temporalTracing: TemporalWorkerTracing | undefined;
  readonly slotWatchdog?: SlotWatchdog;
};

export async function createQueueWorker(
  definition: QueueWorkerDefinition,
  options: CreateQueueWorkerOptions,
  namespace: TemporalNamespace,
): Promise<Worker> {
  const {
    connection,
    workflowsPath,
    workflowUiInterceptorPath,
    domainTaggingInterceptorPath,
    bootstrap,
    temporalTracing,
  } = options;
  if (definition.kind === "workflow") {
    return await Worker.create({
      connection,
      namespace,
      workflowsPath:
        definition.role === "delivery-workflows"
          ? new URL("workflows/delivery.ts", import.meta.url).pathname
          : workflowsPath,
      interceptors: {
        // Keep domain tagging after tracing modules so its span is active.
        workflowModules: [
          workflowUiInterceptorPath,
          ...(temporalTracing?.workflowModules ?? []),
          domainTaggingInterceptorPath,
        ],
      },
      ...(temporalTracing === undefined
        ? {}
        : { sinks: temporalTracing.sinks }),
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
    ...(definition.role === "promotion"
      ? { shutdownGraceTime: PROMOTION_ACTIVITY_DRAIN_MS }
      : {}),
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
