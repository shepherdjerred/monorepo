import * as Sentry from "@sentry/bun";
import {
  errorsServerOptions,
  resolveErrorsDsn,
  sanitizeServerError,
} from "@shepherdjerred/bugsink-config/server";
import { TRPCError } from "@trpc/server";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import { HTTPException } from "hono/http-exception";
import {
  context,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
} from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";
import type { Bootstrap } from "./config.ts";

let sdk: NodeSDK | undefined;
let enabled = false;
let reportingDsn: string | undefined;

const PRISMA_CODE_PATTERN = /^P\d{4}$/u;

function readPrismaCode(error: Error): string | undefined {
  if (error.name !== "PrismaClientKnownRequestError" || !("code" in error)) {
    return undefined;
  }
  const code = error.code;
  return typeof code === "string" && PRISMA_CODE_PATTERN.test(code)
    ? code
    : undefined;
}

function readHttpStatus(error: Error): string | undefined {
  const raw =
    error instanceof HTTPException
      ? error.status
      : error instanceof TRPCError
        ? getHTTPStatusCodeFromError(error)
        : undefined;
  if (raw === undefined || !Number.isInteger(raw) || raw < 400 || raw > 599) {
    return undefined;
  }
  return String(raw);
}

function extractDiagnosticTags(thrown: unknown): Record<string, string> {
  let current: unknown = thrown;
  let prismaCode: string | undefined;
  let httpStatus: string | undefined;
  for (let depth = 0; depth < 16 && current instanceof Error; depth += 1) {
    prismaCode ??= readPrismaCode(current);
    httpStatus ??= readHttpStatus(current);
    if (prismaCode !== undefined && httpStatus !== undefined) break;
    current = current.cause;
  }
  return {
    ...(prismaCode === undefined ? {} : { prismaCode }),
    ...(httpStatus === undefined ? {} : { httpStatus }),
  };
}

/**
 * Redacts private request/exception payloads while preserving structured
 * `prismaCode` and `httpStatus` tags from the thrown error chain so Prisma
 * failures remain diagnosable in Errors.
 */
export function sanitizeTrackerError(
  event: Sentry.ErrorEvent,
  originalException: unknown,
  replacement?: string,
): Sentry.ErrorEvent {
  const sanitized = sanitizeServerError(event, replacement);
  try {
    const tags = extractDiagnosticTags(originalException);
    if (Object.keys(tags).length > 0) sanitized.tags = tags;
  } catch {
    // A thrown object may define throwing getters; still emit the redacted event.
  }
  return sanitized;
}

export function initTrackerErrorReporting(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): void {
  const dsn = resolveErrorsDsn(env);
  if (dsn === undefined) return;
  if (reportingDsn !== undefined) {
    if (reportingDsn !== dsn) {
      throw new Error(
        "Tracker error reporter already initialized with a different DSN",
      );
    }
    return;
  }
  Sentry.init({
    ...errorsServerOptions({
      dsn,
      environment: env["ENVIRONMENT"] ?? "production",
      release: env["VERSION"],
    }),
    defaultIntegrations: false,
    enableOpenTelemetrySetup: false,
    beforeSend: (event, hint) =>
      sanitizeTrackerError(event, hint.originalException),
  });
  reportingDsn = dsn;
}

export async function runWithTrackerErrors(
  operation: () => Promise<void>,
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<void> {
  initTrackerErrorReporting(env);
  try {
    await operation();
  } catch (error) {
    reportError(error);
    if (reportingDsn !== undefined) await Sentry.flush(2000);
    throw error;
  }
}

export function initializeObservability(
  config: Bootstrap,
  telemetryEnabled: boolean,
) {
  initTrackerErrorReporting({
    ERRORS_DSN: config.ERRORS_DSN,
    BUGSINK_DSN: config.BUGSINK_DSN,
    ENVIRONMENT: config.ENVIRONMENT,
    VERSION: config.VERSION,
  });
  enabled = telemetryEnabled;
  if (!enabled) return;
  if (config.OTEL_EXPORTER_OTLP_ENDPOINT === undefined)
    throw new Error("Tracing requires an OTLP endpoint");
  sdk = new NodeSDK({
    resource: resourceFromAttributes({ [ATTR_SERVICE_NAME]: "tracker" }),
    spanProcessors: [
      new BatchSpanProcessor(
        new OTLPTraceExporter({
          url: `${config.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/$/u, "")}/v1/traces`,
        }),
      ),
    ],
    contextManager: new AsyncLocalStorageContextManager(),
  });
  sdk.start();
}
export function reportError(error: unknown) {
  if (reportingDsn !== undefined) Sentry.captureException(error);
}
export async function traceRequest<T>(
  request: Request,
  route: string,
  operation: () => Promise<T>,
): Promise<T> {
  if (!enabled) return operation();
  const parent = propagation.extract(
    context.active(),
    Object.fromEntries(request.headers),
  );
  return context.with(parent, () =>
    trace
      .getTracer("tracker")
      .startActiveSpan(route, { kind: SpanKind.SERVER }, async (span) => {
        span.setAttribute("http.request.method", request.method);
        span.setAttribute("http.route", route);
        try {
          return await operation();
        } catch (error) {
          span.setStatus({ code: SpanStatusCode.ERROR });
          throw error;
        } finally {
          span.end();
        }
      }),
  );
}
export async function shutdownObservability() {
  await Promise.all([
    sdk?.shutdown(),
    reportingDsn === undefined ? undefined : Sentry.flush(2000),
  ]);
}
