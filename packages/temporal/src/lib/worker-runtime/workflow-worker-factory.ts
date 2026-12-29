import path from "node:path";
import { fileURLToPath } from "node:url";
import { VersioningBehavior } from "@temporalio/common";
import { Worker } from "@temporalio/worker";
import type { NativeConnection } from "@temporalio/worker";
import type {
  createTemporalWorkerTracing,
  TemporalWorkflowSpanContext,
} from "@shepherdjerred/temporal-observability/interceptors";
import type { TemporalNamespace } from "#shared/infra/temporal-namespace.ts";
import { WORKFLOW_TASK_POLLER_BEHAVIOR } from "#shared/infra/worker-options.ts";
import type { TemporalBootstrap } from "#shared/infra/temporal-bootstrap.ts";
import type { WorkflowWorkerDefinition } from "#shared/infra/workflow-worker-definitions.ts";

type TemporalWorkerTracing = ReturnType<typeof createTemporalWorkerTracing>;

const DEFAULT_WORKFLOW_BUNDLE_DIR = import.meta.url.startsWith(
  "file:///$bunfs/",
)
  ? "/app/packages/temporal/dist"
  : fileURLToPath(new URL("../../../dist", import.meta.url));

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
  role: string,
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

export type CreateWorkflowQueueWorkerOptions = {
  readonly connection: NativeConnection;
  readonly workflowsPath?: string;
  readonly deliveryWorkflowsPath?: string;
  readonly workflowUiInterceptorPath?: string;
  readonly domainTaggingInterceptorPath?: string;
  readonly bootstrap: TemporalBootstrap;
  readonly temporalTracing: TemporalWorkerTracing | undefined;
  readonly workflowBundleDir?: string;
};

function buildWorkflowCodeOptions(
  definition: WorkflowWorkerDefinition,
  options: CreateWorkflowQueueWorkerOptions,
  prebuiltBundlePath: string | undefined,
) {
  if (prebuiltBundlePath !== undefined) {
    return {
      workflowBundle: { codePath: prebuiltBundlePath },
      sinks: options.temporalTracing?.sinks ?? NOOP_WORKFLOW_EXPORTER_SINK,
    };
  }
  if (
    options.workflowsPath === undefined ||
    options.workflowUiInterceptorPath === undefined ||
    options.domainTaggingInterceptorPath === undefined
  ) {
    throw new Error(
      `Prebuilt workflow bundle not found for role ${definition.role} and no source workflowsPath was provided`,
    );
  }
  return {
    workflowsPath:
      definition.role === "delivery-workflows"
        ? (options.deliveryWorkflowsPath ?? options.workflowsPath)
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

export async function createWorkflowQueueWorker(
  definition: WorkflowWorkerDefinition,
  options: CreateWorkflowQueueWorkerOptions,
  namespace: TemporalNamespace,
): Promise<Worker> {
  const { connection, bootstrap, workflowBundleDir } = options;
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
