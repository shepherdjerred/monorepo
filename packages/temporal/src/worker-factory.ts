import { activityDrainMs } from "@shepherdjerred/ops-model/temporal/worker-drain.ts";
import { Worker } from "@temporalio/worker";
import type { NativeConnection } from "@temporalio/worker";
import type { createTemporalWorkerTracing } from "@shepherdjerred/temporal-observability/interceptors";
import type { TemporalNamespace } from "./shared/infra/temporal-namespace.ts";
import type { TemporalBootstrap } from "./shared/infra/temporal-bootstrap.ts";
import type { QueueWorkerDefinition } from "./worker-config.ts";
import { activityErrorInterceptor } from "./observability/activity-errors.ts";
import { gatewayDenialInterceptor } from "./lib/agent-runner/errors.ts";
import { createWorkflowQueueWorker } from "./lib/worker-runtime/workflow-worker-factory.ts";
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
  readonly workflowBundleDir?: string;
};

export async function createQueueWorker(
  definition: QueueWorkerDefinition,
  options: CreateQueueWorkerOptions,
  namespace: TemporalNamespace,
): Promise<Worker> {
  if (definition.kind === "workflow") {
    return await createWorkflowQueueWorker(
      definition,
      {
        ...options,
        deliveryWorkflowsPath: import.meta.url.startsWith("file:///$bunfs/")
          ? "/app/packages/temporal/src/workflows/delivery.ts"
          : new URL("workflows/delivery.ts", import.meta.url).pathname,
      },
      namespace,
    );
  }
  const { connection, temporalTracing } = options;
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
