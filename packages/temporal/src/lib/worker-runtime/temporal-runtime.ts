import { DefaultLogger, Runtime } from "@temporalio/worker";
import { sanitizeTemporalLogFields } from "@shepherdjerred/temporal-observability/log-fields";
import { log as jsonLog } from "#observability/log.ts";
import type { TemporalBootstrap } from "#shared/infra/temporal-bootstrap.ts";
import type { WorkerRole } from "#shared/infra/worker-role.ts";

export function installTemporalRuntime(
  role: WorkerRole,
  bootstrap: TemporalBootstrap,
): void {
  const metricsAddress = Bun.env["TEMPORAL_METRICS_ADDRESS"] ?? "0.0.0.0:9464";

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
