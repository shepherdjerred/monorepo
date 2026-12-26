import * as Sentry from "@sentry/bun";
import {
  reportingServerOptions,
  resolveErrorsDsn,
  type ErrorContext,
} from "@shepherdjerred/bugsink-config/server";

let initializedDsn: string | undefined;

/** Reports a failure with facts about the request or work that failed. */
export type ReportError = (error: unknown, context?: ErrorContext) => void;

type ConsoleErrorReportingConfig = {
  readonly dsn: string | undefined;
  readonly environment: string;
  readonly release: string | undefined;
};

/**
 * Read error reporting bootstrap from the environment. Every listener and the
 * startup wrapper must resolve the same DSN, so they all use this.
 */
export function consoleErrorReportingFromEnv(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): ConsoleErrorReportingConfig {
  return {
    dsn: resolveErrorsDsn(env),
    environment: env["ENVIRONMENT"] ?? "production",
    release: env["VERSION"],
  };
}

/** Initialize only when a service explicitly supplies a DSN through bootstrap. */
export function consoleErrorReporter(
  config: ConsoleErrorReportingConfig,
): ReportError | undefined {
  const { dsn, environment, release } = config;
  if (dsn === undefined || dsn === "") return undefined;
  if (initializedDsn !== undefined && initializedDsn !== dsn) {
    throw new Error(
      "Console servers in one process must use the same Errors DSN",
    );
  }
  if (initializedDsn === undefined) {
    Sentry.init(reportingServerOptions({ dsn, environment, release }));
    initializedDsn = dsn;
  }
  return reportConsoleError;
}

/** Report a caught background or non-console listener failure, if enabled. */
export function reportConsoleError(
  error: unknown,
  context: ErrorContext = {},
): void {
  if (initializedDsn !== undefined)
    Sentry.captureException(error, { tags: context });
}

/** Initialize before importing a service and flush any failed startup. */
export async function runWithConsoleErrorReporting<T>(
  operation: () => Promise<T>,
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<T> {
  const report = consoleErrorReporter(consoleErrorReportingFromEnv(env));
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
