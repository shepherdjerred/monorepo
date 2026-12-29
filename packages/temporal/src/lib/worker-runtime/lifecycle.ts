import * as Sentry from "@sentry/bun";
import { createTemporalWorkerTracing } from "@shepherdjerred/temporal-observability/interceptors";
import { createValidatedWorkflowSpanSink } from "@shepherdjerred/temporal-observability/workflow-span-sink";
import { exitAfterDrain } from "#lib/worker-exit.ts";
import { log as jsonLog } from "#observability/log.ts";
import { initializeTracing } from "#observability/tracing.ts";
import { executionDomainForTaskQueues } from "#shared/execution-metadata.ts";
import type { WorkerRole } from "#shared/infra/worker-role.ts";
import type { TaskQueue } from "#shared/task-queues.ts";

export function createWorkerTracingRuntime(options: {
  readonly callGraphTracing: boolean;
  readonly environment: string;
  readonly namespace: string;
  readonly role: WorkerRole;
  readonly taskQueues: readonly TaskQueue[];
}) {
  const tracingRuntime = initializeTracing({
    domain: executionDomainForTaskQueues(options.taskQueues),
    environment: options.environment,
    namespace: options.namespace,
    taskQueue: options.taskQueues.join(","),
    workerRole: options.role,
  });
  const { callGraphTracing } = options;
  if (!callGraphTracing) return;
  if (tracingRuntime === undefined) {
    throw new Error(
      "temporal-call-graph-tracing requires TELEMETRY_ENABLED=true",
    );
  }
  return createTemporalWorkerTracing({
    exporter: createValidatedWorkflowSpanSink(
      tracingRuntime.processor,
      tracingRuntime.resource,
    ),
  });
}

export function scheduleForcedExitAfterDrain(): void {
  exitAfterDrain({
    onForcedExit: (fields) => {
      jsonLog(
        "warning",
        "Worker did not exit after its drain completed; forcing exit",
        fields,
      );
    },
  });
}

export function installWorkerSignalHandlers(
  shutdown: (signal: string) => Promise<void>,
): void {
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });
  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
}

export function runWorkerEntrypoint(main: () => Promise<void>): void {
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
}
