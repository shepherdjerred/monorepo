import type { Env, Hono } from "hono";

/** What the cluster asks of this server: is it ready, and how is it doing. */
export function registerServiceRoutes<E extends Env>(
  app: Pick<Hono<E>, "get">,
  dependencies: {
    pingDatabase: () => Promise<unknown>;
    metrics: () => Promise<string>;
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
  app.get("/metrics", async (c) => {
    c.header("Content-Type", "text/plain; version=0.0.4");
    return c.body(await dependencies.metrics());
  });
}
