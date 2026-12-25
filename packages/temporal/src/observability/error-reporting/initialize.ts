import * as Sentry from "@sentry/bun";
import {
  bugsinkServerOptions,
  resolveErrorsDsn,
} from "@shepherdjerred/bugsink-config/server";
import { sanitizeHttpCredentialBreadcrumb } from "#observability/http-credentials.ts";
import { log as jsonLog } from "#observability/log.ts";
import { sanitizeWorkerError } from "#observability/sanitize-error.ts";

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

  Sentry.init({
    ...bugsinkServerOptions({
      dsn,
      environment: env["ENVIRONMENT"] ?? "production",
      release: env["VERSION"],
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
