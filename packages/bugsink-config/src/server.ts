import {
  bunHttpServerIntegration,
  bunServerIntegration,
  httpIntegration,
} from "@sentry/bun";
import type { DataCollection, Integration } from "@sentry/core";
import { bugsinkDataCollection } from "./index.ts";

/**
 * Fail when any `SENTRY_*` variable is set. The Node SDK falls back to these
 * for undefined options and reads trace propagation ones unconditionally, so
 * Bugsink configuration must come only from the application's `BUGSINK_*`
 * settings.
 */
export function assertNoSentryEnvironment(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): void {
  const present = Object.keys(env)
    .filter((key) => key.startsWith("SENTRY_") && env[key] !== undefined)
    .toSorted();
  if (present.length > 0) {
    throw new Error(
      `Unsupported Sentry SDK environment variables: ${present.join(", ")}. Configure Bugsink through BUGSINK_* settings.`,
    );
  }
}

function bugsinkServerIntegrations(defaults: Integration[]): Integration[] {
  return defaults.flatMap((integration) => {
    switch (integration.name) {
      case "ProcessSession":
        return [];
      case "BunServer":
        return [bunServerIntegration({ sessions: false })];
      case "Http":
        return [httpIntegration({ sessions: false })];
      case "BunHttpServer":
        return [bunHttpServerIntegration({ sessions: false })];
      default:
        return [integration];
    }
  });
}

/**
 * Explicit Sentry SDK options for Bun Bugsink clients. Tracing stays
 * unset: any `tracesSampleRate`, including 0, enables SDK span recording, and
 * traces belong to the repository's OpenTelemetry pipeline.
 *
 * `attachStacktrace` is false, the SDK v10 default: SDK v11 defaults it to
 * true, which turns every `captureMessage` into a synthetic exception that
 * Bugsink titles by its top frame instead of the message.
 *
 * `sendClientReports` is false and session tracking is disabled on server
 * integrations because Bugsink/Errors only ingests error events; session and
 * client-report envelopes are ignored on ingest.
 */
export function bugsinkServerOptions({
  dsn,
  environment,
  release,
  env = Bun.env,
}: {
  dsn: string | undefined;
  environment: string;
  release: string | undefined;
  env?: Readonly<Record<string, string | undefined>>;
}): {
  dsn: string | undefined;
  environment: string;
  release: string | undefined;
  debug: false;
  attachStacktrace: false;
  sendClientReports: false;
  dataCollection: DataCollection;
  integrations: (defaults: Integration[]) => Integration[];
} {
  assertNoSentryEnvironment(env);
  return {
    dsn,
    environment,
    release,
    debug: false,
    attachStacktrace: false,
    sendClientReports: false,
    dataCollection: bugsinkDataCollection(),
    integrations: bugsinkServerIntegrations,
  };
}
