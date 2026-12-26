import * as Sentry from "@sentry/bun";
import {
  reportingOptionsFromEnv,
  resolveErrorsDsn,
} from "@shepherdjerred/bugsink-config/server";
import { sanitizeHttpCredentialBreadcrumb } from "#observability/http-credentials.ts";
import { log as jsonLog } from "#observability/log.ts";
import { prepareWorkerError } from "#observability/worker-error-event.ts";

/**
 * Connect the worker to Errors. Local and test workers may run without a DSN.
 * A production worker without one still starts, because losing its queue is
 * worse than losing its reports, but says so at error level. The homelab fleet
 * policy test rejects such a Deployment before it ships.
 */
export function initializeErrorReporting(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): void {
  const dsn = resolveErrorsDsn(env);
  if (dsn === undefined) {
    if (env["ENVIRONMENT"] === "production") {
      jsonLog(
        "error",
        "ERRORS_DSN is not set; this worker's failures will not reach Errors",
        { workerRole: env["TEMPORAL_WORKER_ROLE"] },
      );
    }
    return;
  }

  // The shared options leave tracing off: the SDK would otherwise register the
  // global tracer before initializeTracing() and no span would reach Tempo.
  Sentry.init({
    ...reportingOptionsFromEnv(env),
    beforeBreadcrumb: sanitizeHttpCredentialBreadcrumb,
    beforeSend: prepareWorkerError,
  });
  jsonLog("info", "Error reporting initialized");
}
