import { createStormStatsErrorOptions } from "./server/error-reporting.ts";
import { startStormStatsServer } from "./server/index.ts";
import * as Sentry from "@sentry/bun";
import { initServerTracing } from "@shepherdjerred/bugsink-config/otel";

const tracing = initServerTracing({ serviceName: "storm-stats" });
Sentry.init(
  createStormStatsErrorOptions(Bun.env["ENVIRONMENT"] ?? "production"),
);

const running = await startStormStatsServer();

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.warn(`storm-stats received ${signal}; shutting down`);
  await running.stop();
  await tracing.shutdown();
  await Sentry.close(2000);
  process.exit(0);
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});
process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
