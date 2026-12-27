import { reportRepeatingFailure } from "@shepherdjerred/bugsink-config/server";
import { Hono } from "hono";
import { config } from "../config.ts";
import { registry } from "../metrics.ts";
import {
  API_TOKEN_PREFIX,
  extractBearerToken,
  hashApiToken,
  verifyBootstrapToken,
} from "../v1/auth-types.ts";
import type { FacetStore } from "../v1/types.ts";

const startTime = Date.now();

export type HealthRouteOptions = {
  store: FacetStore;
  getAuthToken?: (() => string) | undefined;
  /**
   * Named dependency checks `/readyz` runs. A check that rejects marks that
   * dependency down. Omitted for the in-memory `--fixture` twin, which has
   * no dependency to lose.
   */
  readyChecks?: Readonly<Record<string, () => Promise<void>>> | undefined;
};

async function isHealthRequestAuthenticated(
  authorizationHeader: string | undefined,
  configuredAuthToken: string,
  store: FacetStore,
): Promise<boolean> {
  const token = extractBearerToken(authorizationHeader);
  if (
    configuredAuthToken !== "" &&
    token !== null &&
    verifyBootstrapToken(token, configuredAuthToken)
  ) {
    return true;
  }
  if (token?.startsWith(API_TOKEN_PREFIX) === true) {
    const matched = await store.authenticateApiToken(hashApiToken(token));
    return matched !== null;
  }
  return configuredAuthToken === "";
}

export function createHealthRoutes(options: HealthRouteOptions): Hono {
  const readAuthToken = options.getAuthToken ?? (() => config.authToken);
  const routes = new Hono();

  routes.get("/api/health", async (c) => {
    const authenticated = await isHealthRequestAuthenticated(
      c.req.header("Authorization"),
      readAuthToken(),
      options.store,
    );

    return c.json({
      success: true,
      data: {
        status: "ok",
        version: "0.1.0",
        uptime: Math.round((Date.now() - startTime) / 1000),
        authenticated,
      },
    });
  });

  // Liveness only says the process serves HTTP; it never touches PostgreSQL, so
  // a database outage cannot make the kubelet restart a healthy process.
  routes.get("/healthz", (c) => c.json({ status: "ok" }));

  // Readiness is 200 only when every dependency answers, so Kubernetes stops
  // routing to a pod whose store is down. Each failed check is named.
  routes.get("/readyz", async (c) => {
    const entries = await Promise.all(
      Object.entries(options.readyChecks ?? {}).map(
        async ([name, check]): Promise<[string, boolean]> => {
          try {
            await check();
            return [name, true];
          } catch (error: unknown) {
            reportRepeatingFailure("readiness_check_failed", error, {
              operation: `readiness:${name}`,
            });
            return [name, false];
          }
        },
      ),
    );
    const ready = entries.every(([, up]) => up);
    return c.json(
      {
        status: ready ? "ok" : "unavailable",
        checks: Object.fromEntries(
          entries.map(([name, up]) => [name, up ? "ok" : "down"]),
        ),
      },
      ready ? 200 : 503,
    );
  });

  routes.get("/metrics", async (c) => {
    const metrics = await registry.metrics();
    return c.text(metrics, 200, {
      "Content-Type": registry.contentType,
    });
  });

  return routes;
}
