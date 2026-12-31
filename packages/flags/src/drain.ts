import type { KubernetesReader } from "@shepherdjerred/console-server";
import type { Env, MiddlewareHandler } from "hono";
import { z } from "zod";
import { createProjectedFlagsKubernetesReader } from "./ingress-proxy.ts";

/**
 * A rolling release deletes the outgoing pod once the incoming one is ready.
 * Kubernetes marks the outgoing endpoint not ready when it sends SIGTERM, but
 * every node's proxy applies that a moment later, so a process that stops
 * listening at once refuses the evaluations still routed to it. The draining
 * process keeps serving, reports itself unready, and asks clients to reconnect
 * (`Connection: close`) until it has evidence that routing moved: its own
 * endpoint is not ready and another one is. A quiet window with no consumer
 * request then covers the last proxies. Without that evidence (no other ready
 * pod, or an unreadable API) it serves until the bound and then stops.
 */
export type FlagsDrain = {
  readonly draining: () => boolean;
  /** Records a request's arrival; probes and scrapes are not counted. */
  readonly observe: (path: string) => void;
  /** Starts draining and resolves once routing moved away, or at the bound. */
  readonly untilDrained: () => Promise<void>;
};

export type FlagsDrainOptions = {
  /** True once proxies route new connections to another pod, not this one. */
  readonly unrouted: () => Promise<boolean>;
  /** After `unrouted`, how long no request may arrive before stopping. */
  readonly quietMs?: number;
  /** How often to ask `unrouted` while it is false. */
  readonly pollMs?: number;
  /** The drain ends here, inside the pod's termination grace period. */
  readonly maxMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
};

export const FLAGS_DRAIN_QUIET_MS = 2000;
export const FLAGS_DRAIN_POLL_MS = 500;
/** Below `terminationGracePeriodSeconds` (45 s), which also covers the stop. */
export const FLAGS_DRAIN_MAX_MS = 25_000;

const PROBES = new Set(["/healthz", "/readyz", "/metrics"]);

async function routedAway(unrouted: () => Promise<boolean>): Promise<boolean> {
  try {
    return await unrouted();
  } catch {
    // A failed read is not evidence; keep serving and ask again.
    return false;
  }
}

export function createFlagsDrain({
  unrouted,
  quietMs = FLAGS_DRAIN_QUIET_MS,
  pollMs = FLAGS_DRAIN_POLL_MS,
  maxMs = FLAGS_DRAIN_MAX_MS,
  now = () => performance.now(),
  sleep = Bun.sleep,
}: FlagsDrainOptions): FlagsDrain {
  let draining = false;
  let lastRequestAt = Number.NEGATIVE_INFINITY;
  return {
    draining: () => draining,
    observe: (path) => {
      if (!PROBES.has(path)) lastRequestAt = now();
    },
    untilDrained: async () => {
      draining = true;
      const deadline = now() + maxMs;
      let movedAt: number | undefined;
      while (now() < deadline) {
        if (movedAt === undefined) {
          if (await routedAway(unrouted)) {
            movedAt = now();
          } else {
            await sleep(Math.min(pollMs, deadline - now()));
            continue;
          }
        }
        const quietLeft = quietMs - (now() - Math.max(lastRequestAt, movedAt));
        if (quietLeft <= 0) return;
        await sleep(Math.min(quietLeft, deadline - now()));
      }
    },
  };
}

/**
 * Counts each request toward the quiet window and, while draining, closes the
 * connection after the response so a pooled client reconnects through a
 * proxy that routes to the ready pod.
 */
export function drainMiddleware<E extends Env>(
  drain: FlagsDrain | undefined,
): MiddlewareHandler<E> {
  return async (c, next) => {
    drain?.observe(c.req.path);
    await next();
    if (drain?.draining() === true) c.res.headers.set("Connection", "close");
  };
}

const EndpointSliceList = z.object({
  items: z.array(
    z.looseObject({
      endpoints: z
        .array(
          z.looseObject({
            conditions: z
              .looseObject({ ready: z.boolean().optional() })
              .optional(),
            targetRef: z.looseObject({ name: z.string() }).optional(),
          }),
        )
        .nullish(),
    }),
  ),
});

/**
 * Whether the `flags` Service routes away from `podName`: none of its
 * endpoints for this pod is ready, and another pod's is.
 */
export function createFlagsEndpointObserver(
  podName: string,
  read: KubernetesReader,
): () => Promise<boolean> {
  const path = `/apis/discovery.k8s.io/v1/namespaces/flags/endpointslices?labelSelector=${encodeURIComponent(
    "kubernetes.io/service-name=flags",
  )}`;
  return async () => {
    const endpoints = EndpointSliceList.parse(await read(path)).items.flatMap(
      (slice) => slice.endpoints ?? [],
    );
    const ownReady = endpoints.some(
      (endpoint) =>
        endpoint.targetRef?.name === podName &&
        endpoint.conditions?.ready !== false,
    );
    const otherReady = endpoints.some(
      (endpoint) =>
        endpoint.targetRef?.name !== podName &&
        endpoint.conditions?.ready === true,
    );
    return otherReady && !ownReady;
  };
}

/**
 * The drain for a pod behind the `flags` Service: `FLAGS_POD_NAME` (the
 * downward API) names this pod, and the EndpointSlices are read with the
 * projected token in `FLAGS_INGRESS_IDENTITY_DIR`. Without `FLAGS_POD_NAME`
 * (a local process) there is no Service to drain from, and a signal stops the
 * process at once.
 */
export function drainFromEnv(
  env: Record<string, string | undefined> = Bun.env,
): FlagsDrain | undefined {
  const podName = env["FLAGS_POD_NAME"]?.trim();
  if (podName === undefined || podName.length === 0) return undefined;
  const directory = env["FLAGS_INGRESS_IDENTITY_DIR"]?.trim();
  if (directory === undefined || directory.length === 0) {
    throw new Error(
      "FLAGS_POD_NAME requires FLAGS_INGRESS_IDENTITY_DIR: the drain reads EndpointSlices with its projected token",
    );
  }
  return createFlagsDrain({
    unrouted: createFlagsEndpointObserver(
      podName,
      createProjectedFlagsKubernetesReader(directory),
    ),
  });
}
