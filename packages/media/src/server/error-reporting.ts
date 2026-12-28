import {
  flushServerErrors,
  initServerErrorReporting,
  reportServerError,
  type ErrorContext,
} from "@shepherdjerred/bugsink-config/server";
import { mediaRequestFailure } from "./validation.ts";

/** Start first-party Errors reporting from `ERRORS_DSN` (or `BUGSINK_DSN`). */
export function initMediaErrorReporting(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): void {
  initServerErrorReporting(env);
}

/** Report an unexpected Media server error with service and request context. */
export function reportMediaError(error: unknown, context?: ErrorContext): void {
  reportServerError(error, { service: "media", ...context });
}

/** Run an async server operation and report any thrown error to Errors. */
export async function runWithMediaErrorReporting<T>(
  operation: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    reportMediaError(error, { operation });
    throw error;
  }
}

/** Structured JSON logger for server telemetry sinks. */
export function logTelemetryEntry(entry: unknown): void {
  console.error(JSON.stringify(entry));
}

/** Report and log an unexpected Media HTTP request failure. */
export function logAndReportMediaRequestError(
  error: Error,
  requestId: string,
): void {
  reportMediaError(error, { requestId });
  console.error(JSON.stringify(mediaRequestFailure(error, requestId)));
}

/** Register SIGTERM/SIGINT shutdown that stops listeners, closes resources, and flushes Errors. */
export function registerMediaShutdown(
  stopListeners: () => Promise<unknown>,
  closeResources: () => Promise<unknown>,
): void {
  const stop = async () => {
    await stopListeners();
    await Promise.all([closeResources(), flushServerErrors()]);
  };
  process.on("SIGTERM", () => void stop());
  process.on("SIGINT", () => void stop());
}
