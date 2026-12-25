import * as Sentry from "@sentry/bun";
import {
  bugsinkServerOptions,
  resolveErrorsDsn,
  sanitizeServerError,
} from "@shepherdjerred/bugsink-config/server";
import { TRPCError } from "@trpc/server";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import { HTTPException } from "hono/http-exception";

let initializedDsn: string | undefined;

const PRISMA_ERROR_CODE = /^P\d{4}$/u;

function prismaCode(error: Error): string | undefined {
  // Each application owns its own generated Prisma client.
  if (error.name !== "PrismaClientKnownRequestError" || !("code" in error)) {
    return undefined;
  }
  const code = error.code;
  return typeof code === "string" && PRISMA_ERROR_CODE.test(code)
    ? code
    : undefined;
}

function httpStatus(error: Error): string | undefined {
  let status: number | undefined;
  if (error instanceof HTTPException) status = error.status;
  else if (error instanceof TRPCError)
    status = getHTTPStatusCodeFromError(error);
  if (
    status !== undefined &&
    Number.isInteger(status) &&
    status >= 400 &&
    status <= 599
  ) {
    return String(status);
  }
  return undefined;
}

function consoleDiagnostics(error: unknown): Record<string, string> {
  let cause = error;
  let code: string | undefined;
  let status: string | undefined;
  for (let depth = 0; depth < 16 && cause instanceof Error; depth++) {
    code ??= prismaCode(cause);
    status ??= httpStatus(cause);
    if (code !== undefined && status !== undefined) break;
    cause = cause.cause;
  }
  return {
    ...(code === undefined ? {} : { prismaCode: code }),
    ...(status === undefined ? {} : { httpStatus: status }),
  };
}

/** Redact the SDK event, then retain diagnostic codes from the actual thrown error. */
export function sanitizeConsoleError(
  event: Sentry.ErrorEvent,
  originalException: unknown,
  replacement?: string,
): Sentry.ErrorEvent {
  const sanitized = sanitizeServerError(event, replacement);
  try {
    const tags = consoleDiagnostics(originalException);
    if (Object.keys(tags).length > 0) sanitized.tags = tags;
  } catch {
    // A thrown object can have accessors. Still send the redacted event.
  }
  return sanitized;
}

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
): ((error: unknown) => void) | undefined {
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
      beforeSend: (event, hint) =>
        sanitizeConsoleError(event, hint.originalException),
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
