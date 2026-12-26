// streambot runs on Bun (`bun run src/index.ts`), so we use `@sentry/bun` —
// the SDK that uses Bun's native fetch transport. `@sentry/node` installs
// Node HTTP-module hooks that silently fail under Bun, so events are queued
// but never POSTed to Bugsink.
import * as Sentry from "@sentry/bun";
import {
  reportingServerOptions,
  resolveErrorsDsn,
  type ErrorContext,
} from "@shepherdjerred/bugsink-config/server";
import { logger } from "@shepherdjerred/streambot/util/logger.ts";

const log = logger.child("observability:bugsink");

/** The project, release and environment Streambot reports errors under. */
export type BugsinkReporting = {
  readonly dsn: string;
  readonly release: string | null;
  readonly environment: string;
};

/**
 * The public error ingest hosts (`logging.sjer.red` primary, `bugsink.sjer.red`
 * compatibility alias). A DSN anywhere else is cluster-internal and must not reach a browser.
 */
export const PUBLIC_BUGSINK_HOST = "bugsink.sjer.red";
export const PUBLIC_BUGSINK_HOSTS: ReadonlySet<string> = new Set([
  "logging.sjer.red",
  PUBLIC_BUGSINK_HOST,
]);

/**
 * What a browser may report with: the server's own reporting, but only when its DSN is an
 * `https:` URL on a public error ingest host. An internal, plain-HTTP or malformed DSN yields `null`,
 * so the browser reports nothing rather than learning a cluster address.
 */
export function browserBugsink(
  reporting: BugsinkReporting | null,
): BugsinkReporting | null {
  if (reporting === null) return null;
  let url: URL;
  try {
    url = new URL(reporting.dsn);
  } catch {
    return null;
  }
  return url.protocol === "https:" &&
    PUBLIC_BUGSINK_HOSTS.has(url.hostname) &&
    url.port === ""
    ? reporting
    : null;
}

/**
 * Initialize Bugsink error reporting. No-op when neither ERRORS_DSN nor legacy
 * BUGSINK_DSN is set (local dev). VERSION is baked into the image (buildImageHelper) and ENVIRONMENT is
 * provided by the homelab deployment; both surface as the Bugsink
 * release/environment so issues are attributable to a deploy.
 *
 * Returns what it initialised with, or `null` when disabled, so the web remote can hand the same
 * project, release and environment to signed-in browsers (see `browserBugsink`). This is the one
 * place the DSN is read; the value itself is never logged.
 */
export function initializeBugsink(): BugsinkReporting | null {
  const dsn = resolveErrorsDsn();
  if (dsn === undefined) {
    log.info("Error reporting disabled: ERRORS_DSN not set");
    return null;
  }
  const environment = Bun.env["ENVIRONMENT"] ?? "production";
  const release = Bun.env["VERSION"];

  Sentry.init(reportingServerOptions({ dsn, environment, release }));

  log.info("Bugsink initialized");
  return {
    dsn,
    release: release === undefined || release === "" ? null : release,
    environment,
  };
}

/** Report a Streambot runtime failure to Errors with searchable operation/context tags. */
export function reportStreambotError(
  error: unknown,
  context: ErrorContext,
  fingerprint?: string[],
): void {
  Sentry.captureException(error, {
    level: "error",
    tags: context,
    ...(fingerprint === undefined ? {} : { fingerprint }),
  });
}

/** Report a mid-stream crash or short-end with standard streamer tags and fingerprint. */
export function reportStreamCrash(
  error: unknown,
  details: {
    readonly kind: "crash" | "ended-short";
    readonly transport: string;
    readonly pipeline: string;
    readonly exitCode?: number | null;
  },
): void {
  reportStreambotError(
    error,
    {
      component: "streamer",
      operation: "stream.playback",
      kind: details.kind,
      transport: details.transport,
      pipeline: details.pipeline,
      exitCode: details.exitCode ?? undefined,
    },
    [
      "streambot-stream-crash",
      details.kind,
      details.transport,
      details.pipeline,
    ],
  );
}

/** Flush buffered error events before exiting on a fatal startup failure. */
export async function flushStreambotErrors(): Promise<void> {
  await Sentry.flush(2000);
}

/** Run the Streambot entrypoint, reporting and flushing fatal startup errors. */
export async function runWithStreambotErrors(
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    log.error("streambot fatal error", {
      error: error instanceof Error ? error.message : String(error),
    });
    reportStreambotError(error, {
      component: "streambot",
      operation: "startup",
    });
    await flushStreambotErrors();
    throw error;
  }
}
