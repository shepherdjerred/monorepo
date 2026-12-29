import { Hono, type Env } from "hono";
import { IDLE_TIMEOUT_SECONDS } from "#server/idle-timeout.ts";
import { mountMediaClient } from "#server/static/client.ts";

/** What the cluster asks of the public listener: only readiness, never metrics. */
export function registerServiceRoutes<E extends Env>(
  app: Pick<Hono<E>, "get">,
  dependencies: {
    pingDatabase: () => Promise<unknown>;
  },
): void {
  app.get("/readyz", async (c) => {
    try {
      await dependencies.pingDatabase();
      return c.json({ status: "ready" });
    } catch {
      return c.json({ status: "unavailable", dependency: "database" }, 503);
    }
  });
}

/** Dedicated internal Prometheus scrape listener isolated from the public port. */
export function createMetricsApp(metrics: () => Promise<string>): Hono {
  const app = new Hono();
  app.get("/metrics", async (c) => {
    c.header("Content-Type", "text/plain; version=0.0.4");
    c.header("Cache-Control", "no-store");
    return c.body(await metrics());
  });
  app.notFound((c) => c.text("Not Found", 404));
  return app;
}

export function startMetricsServer(
  hostname: string,
  port: number | undefined,
  metrics: () => Promise<string>,
): ReturnType<typeof Bun.serve> | undefined {
  if (port === undefined) return undefined;
  return Bun.serve({
    hostname,
    port,
    idleTimeout: IDLE_TIMEOUT_SECONDS,
    fetch: createMetricsApp(metrics).fetch,
  });
}

export function serveMediaHttp<E extends Env>(options: {
  app: Hono<E>;
  hostname: string;
  port: number;
  metricsPort: number | undefined;
  pingDatabase: () => Promise<unknown>;
  metrics: () => Promise<string>;
  clientRoot: string;
}) {
  registerServiceRoutes(options.app, { pingDatabase: options.pingDatabase });
  mountMediaClient(options.app, options.clientRoot);
  const server = Bun.serve({
    hostname: options.hostname,
    port: options.port,
    idleTimeout: IDLE_TIMEOUT_SECONDS,
    fetch: options.app.fetch,
  });
  const metricsServer = startMetricsServer(
    options.hostname,
    options.metricsPort,
    options.metrics,
  );
  return {
    server,
    metricsServer,
    stop: () => Promise.all([server.stop(), metricsServer?.stop()]),
  };
}
