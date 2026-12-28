import { createStormStatsErrorOptions } from "./server/error-reporting.ts";
import { startStormStatsServer } from "./server/index.ts";
import { SMOKE_ENVIRONMENT, probeListeners } from "./smoke.ts";
import * as Sentry from "@sentry/bun";
import { initServerTracing } from "@shepherdjerred/bugsink-config/otel";

const tracing = initServerTracing({ serviceName: "storm-stats" });
Sentry.init(
  createStormStatsErrorOptions(Bun.env["ENVIRONMENT"] ?? "production"),
);

if (process.argv.includes("--smoke")) {
  const running = await startStormStatsServer({
    env: {
      ...SMOKE_ENVIRONMENT,
      STORM_STATS_CLIENT_ROOT: Bun.env["STORM_STATS_CLIENT_ROOT"],
    },
  });
  try {
    await probeListeners();
  } finally {
    await running.stop(true);
    await tracing.shutdown();
    await Sentry.close(2000);
  }
  process.stdout.write("storm-stats smoke passed\n");
} else {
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
}
