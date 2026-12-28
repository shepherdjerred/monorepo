import * as Sentry from "@sentry/bun";
import {
  reportingServerOptions,
  type ErrorContext,
} from "@shepherdjerred/bugsink-config/server";
import type { SpanProcessor } from "@opentelemetry/sdk-trace";
import { gameErrorsDsn } from "#src/observability/errors-dsn.ts";
import { initializeTracing } from "#src/observability/tracing.ts";
import type { Logger } from "#src/logger.ts";

// Peer userbot Discord user IDs supplied by the deployment (homelab cdk8s defines the
// canonical list and passes each bot its peers as "all - self" via PEER_USERBOT_IDS).
// Empty when running locally; the Go-Live heuristic then catches peer userbots instead.
export function readPeerUserbotIds(): readonly string[] {
  const raw = Bun.env["PEER_USERBOT_IDS"];
  return raw === undefined
    ? []
    : raw
        .split(",")
        .map((id) => id.trim())
        .filter((id) => id.length > 0);
}

export type GameObservabilityOptions = {
  /** Resource `service.name` for tracing (e.g. "discord-plays-pokemon"). */
  serviceName: string;
  /** Errors DSN baked per game; ERRORS_DSN or legacy BUGSINK_DSN overrides it. */
  bugsinkDsn: string;
  /** Structured logger the shared modules log through (the game's winston logger). */
  logger: Logger;
  /**
   * Optional span-processor wrapper for tracing (pokemon inserts llm-observability's
   * archive layer here so that dependency stays out of core).
   */
  wrapSpanProcessor?: (processor: SpanProcessor) => SpanProcessor;
};

/**
 * Shared process observability: initialise Errors (Sentry) + OTLP tracing.
 *
 * Sentry.init runs first with `enableOpenTelemetrySetup: false` so it doesn't
 * register the global OTel TracerProvider before initializeTracing()'s NodeSDK
 * does (otherwise spans route through the Sentry SDK's sampler and never reach Tempo).
 */
export function initializeGameObservability(
  options: GameObservabilityOptions,
): void {
  Sentry.init(
    reportingServerOptions({
      dsn: gameErrorsDsn(options.bugsinkDsn),
      environment: Bun.env["ENVIRONMENT"] ?? Bun.env.NODE_ENV ?? "development",
      // VERSION is baked into the image at build time.
      release: Bun.env["VERSION"],
    }),
  );

  // Start OTLP tracing before any traced network work (Discord login, voice).
  initializeTracing({
    serviceName: options.serviceName,
    logger: options.logger,
    ...(options.wrapSpanProcessor === undefined
      ? {}
      : { wrapSpanProcessor: options.wrapSpanProcessor }),
  });
}

/** Report a game backend or bot failure to Errors with searchable tags. */
export function reportGameError(
  error: unknown,
  context: ErrorContext = {},
  fingerprint?: string[],
): void {
  Sentry.captureException(error, {
    level: "error",
    tags: context,
    ...(fingerprint === undefined ? {} : { fingerprint }),
  });
}

/** Flush buffered game error events before exiting on a fatal failure. */
export async function flushGameErrors(): Promise<void> {
  await Sentry.flush(2000);
}
