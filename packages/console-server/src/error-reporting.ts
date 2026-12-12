import * as Sentry from "@sentry/bun";
import {
  bugsinkServerOptions,
  sanitizeServerError,
} from "@shepherdjerred/bugsink-config/server";

let initializedDsn: string | undefined;

/** Initialize only when a service explicitly supplies a DSN through bootstrap. */
export function consoleErrorReporter(config: {
  readonly dsn: string | undefined;
  readonly environment: string;
  readonly release: string | undefined;
}): ((error: unknown) => void) | undefined {
  const { dsn, environment, release } = config;
  if (dsn === undefined || dsn === "") return undefined;
  if (initializedDsn !== undefined && initializedDsn !== dsn) {
    throw new Error(
      "Console servers in one process must use the same Errors DSN",
    );
  }
  if (initializedDsn === undefined) {
    Sentry.init({
      ...bugsinkServerOptions({
        dsn,
        environment,
        release,
      }),
      // Console middleware reports failures itself; disable automatic hooks to
      // avoid capturing the same exception twice or taking over OTel tracing.
      defaultIntegrations: false,
      enableOpenTelemetrySetup: false,
      beforeSend: (event) => sanitizeServerError(event),
    });
    initializedDsn = dsn;
  }
  return (error) => {
    Sentry.captureException(error);
  };
}

/** Report a caught background or non-console listener failure, if enabled. */
export function reportConsoleError(error: unknown): void {
  if (initializedDsn !== undefined) Sentry.captureException(error);
}

/** Initialize before importing a service and flush any failed startup. */
export async function runWithConsoleErrorReporting<T>(
  operation: () => Promise<T>,
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<T> {
  const report = consoleErrorReporter({
    dsn: env["BUGSINK_DSN"],
    environment: env["ENVIRONMENT"] ?? "production",
    release: env["VERSION"],
  });
  try {
    return await operation();
  } catch (error) {
    report?.(error);
    await flushConsoleReporting();
    throw error;
  }
}

/** Flush without closing: a process may have multiple console listeners. */
export async function flushConsoleReporting(): Promise<void> {
  if (initializedDsn !== undefined) await Sentry.flush(2000);
}
