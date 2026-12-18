import type { Env, Hono } from "hono";
import type { Drain } from "./drain.ts";

/**
 * How long `/readyz` waits for PostgreSQL. It stays under the readiness
 * probe's 5 s timeout (packages/homelab/src/cdk8s/src/cdk8s-charts/platform/delivery.ts).
 */
const READINESS_TIMEOUT_MS = 3000;

type Readiness = {
  /** One round trip through the API's own connection pool. */
  ping: () => Promise<unknown>;
  /** The process's shutdown drain; a draining API reports itself unready. */
  drain?: Drain | undefined;
  timeoutMs?: number;
};

/**
 * Whether the pool answers within the bound. Every probe asks again, so a pool
 * that wedges after startup turns the pod unready (INC-147). Concurrent probes
 * share one round trip.
 */
function databaseAnswers(
  ping: () => Promise<unknown>,
  timeoutMs = READINESS_TIMEOUT_MS,
) {
  let inFlight: Promise<boolean> | null = null;
  async function answered() {
    try {
      await ping();
      return true;
    } catch {
      return false;
    }
  }
  async function probe() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        resolve(false);
      }, timeoutMs);
    });
    try {
      return await Promise.race([answered(), expired]);
    } finally {
      clearTimeout(timer);
      inFlight = null;
    }
  }
  return async () => {
    inFlight ??= probe();
    return await inFlight;
  };
}

/** `/readyz`: ready only while not draining and PostgreSQL answers. */
export function registerReadinessRoute<E extends Env>(
  app: Hono<E>,
  readiness: Readiness,
) {
  const answers = databaseAnswers(readiness.ping, readiness.timeoutMs);
  app.get("/readyz", async (c) => {
    if (readiness.drain?.draining() === true)
      return c.json({ status: "draining" }, 503);
    return (await answers())
      ? c.json({ status: "ok" })
      : c.json({ status: "unavailable" }, 503);
  });
}
