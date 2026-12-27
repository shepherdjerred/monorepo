import * as SentryLib from "@sentry/bun";
import {
  reportingServerOptions,
  resolveErrorsDsn,
} from "@shepherdjerred/bugsink-config/server";

const dsn = resolveErrorsDsn(Bun.env);
const enabled = Bun.env["BUGSINK_ENABLED"] !== "false";

// Graceful shutdown handler to flush pending events before exit
async function gracefulShutdown(): Promise<void> {
  console.log("Shutting down, flushing error events...");
  await SentryLib.close(2000);
  process.exit(0);
}

if (enabled && dsn !== undefined) {
  SentryLib.init(
    reportingServerOptions({
      dsn,
      environment:
        Bun.env["ENVIRONMENT"] ??
        Bun.env["BUGSINK_ENVIRONMENT"] ??
        "development",
      release: Bun.env["VERSION"] ?? Bun.env["BUGSINK_RELEASE"],
    }),
  );
  console.log("Error reporting initialized");

  process.on("SIGTERM", () => void gracefulShutdown());
  process.on("SIGINT", () => void gracefulShutdown());
} else {
  console.log("Error reporting disabled or DSN not configured");
}
