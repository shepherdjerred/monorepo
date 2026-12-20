import {
  initFeatureFlags,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags";
import { BootstrapSchema, behaviorConfig } from "#infrastructure/config.ts";
import { createChangeHub } from "#infrastructure/change-hub.ts";
import { createDatabase } from "#infrastructure/database.ts";
import { logEvent } from "#infrastructure/log.ts";
import { createObjectStore } from "#infrastructure/object-store.ts";
import { startServer } from "#server/server.ts";
import * as Sentry from "@sentry/bun";
import { privateServerErrorOptions } from "@shepherdjerred/bugsink-config/server";
import { sanitizeConsoleError } from "@shepherdjerred/console-server";

const errorReplacement = "Artifacts error (details redacted)";
Sentry.init({
  ...privateServerErrorOptions(
    Bun.env["ENVIRONMENT"] ?? "production",
    errorReplacement,
  ),
  beforeSend: (event, hint) =>
    sanitizeConsoleError(event, hint.originalException, errorReplacement),
});

const config = BootstrapSchema.parse(Bun.env);
await initFeatureFlags({
  onInitializationFailure: (message) => {
    logEvent("artifacts_feature_flags_init_failed", { detail: message });
  },
});
const settings = behaviorConfig(config.ENVIRONMENT, {
  flagsDisabled: config.FEATURE_FLAGS_MODE === "disabled",
});
const operators = await settings.value("operatorLogins");
if (operators.length === 0) logEvent("artifacts_no_operator_logins");
const db = createDatabase(config.DATABASE_URL);
const hub = createChangeHub(config.DATABASE_URL);
const { server, listening } = await startServer({
  config,
  db,
  store: createObjectStore(config),
  settings,
  hub,
});
// A database outage is retried in the background and never delays startup.
void hub.start();
logEvent("artifacts_listening", { port: listening.port ?? 0 });

async function shutdown() {
  // Ends open streams, which would otherwise hold the graceful stop.
  await hub.stop();
  await server.stop();
  await db.$disconnect();
  await shutdownFeatureFlags();
  await Sentry.close(2000);
}
process.once("SIGINT", () => {
  void shutdown();
});
process.once("SIGTERM", () => {
  void shutdown();
});
