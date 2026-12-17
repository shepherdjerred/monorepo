import { expect, test } from "vitest";
import { createFlagsEvaluationApp } from "./app.ts";
import { createFlagsApp } from "./app.test-support.ts";
import {
  createFlagsDrain,
  createFlagsEndpointObserver,
  drainFromEnv,
  type FlagsDrain,
} from "./drain.ts";
import { FlagStore } from "./store.ts";

/** A clock that `sleep` advances, so a drain runs without waiting. */
function fakeClock() {
  let time = 0;
  return {
    now: () => time,
    sleep: async (ms: number) => {
      time += Math.max(ms, 0);
      await Promise.resolve();
    },
    advance: (ms: number) => {
      time += ms;
    },
  };
}

test("a drain waits for routing to move, then for a quiet window", async () => {
  const clock = fakeClock();
  let asked = 0;
  const drain = createFlagsDrain({
    // Routing moves on the third read.
    unrouted: async () => {
      asked += 1;
      return asked >= 3;
    },
    quietMs: 2000,
    pollMs: 500,
    maxMs: 25_000,
    ...clock,
  });
  expect(drain.draining()).toBe(false);
  await drain.untilDrained();
  expect(drain.draining()).toBe(true);
  expect(asked).toBe(3);
  // Two polls before the evidence, then the quiet window.
  expect(clock.now()).toBe(1000 + 2000);
});

test("a consumer request restarts the quiet window, and a probe does not", async () => {
  const clock = fakeClock();
  let sleeps = 0;
  const drain: FlagsDrain = createFlagsDrain({
    unrouted: async () => true,
    quietMs: 2000,
    maxMs: 25_000,
    now: clock.now,
    sleep: async (ms) => {
      sleeps += 1;
      // A request arrives during the first wait; probes keep arriving.
      if (sleeps === 1) {
        clock.advance(500);
        drain.observe("/v1/evaluate");
        drain.observe("/readyz");
        await clock.sleep(ms - 500);
        return;
      }
      drain.observe("/healthz");
      await clock.sleep(ms);
    },
  });
  await drain.untilDrained();
  // The request at 500 ms moved the window's end from 2000 to 2500.
  expect(clock.now()).toBe(2500);
});

test("without evidence that routing moved, a drain serves until its bound", async () => {
  const clock = fakeClock();
  const drain = createFlagsDrain({
    unrouted: async () => {
      throw new Error("KUBE_HTTP_403");
    },
    maxMs: 25_000,
    ...clock,
  });
  await drain.untilDrained();
  expect(clock.now()).toBe(25_000);
});

function sliceList(
  endpoints: { name: string; ready?: boolean }[],
): Record<string, unknown> {
  return {
    items: [
      {
        endpoints: endpoints.map(({ name, ready }) => ({
          targetRef: { kind: "Pod", name },
          conditions: ready === undefined ? {} : { ready },
        })),
      },
    ],
  };
}

test.each([
  {
    name: "another pod is ready and this one is not",
    endpoints: [
      { name: "flags-old", ready: false },
      { name: "flags-new", ready: true },
    ],
    moved: true,
  },
  {
    name: "this pod's endpoint is gone",
    endpoints: [{ name: "flags-new", ready: true }],
    moved: true,
  },
  {
    name: "this pod is still ready",
    endpoints: [
      { name: "flags-old", ready: true },
      { name: "flags-new", ready: true },
    ],
    moved: false,
  },
  {
    name: "this pod's readiness is unknown, which proxies treat as ready",
    endpoints: [{ name: "flags-old" }, { name: "flags-new", ready: true }],
    moved: false,
  },
  {
    name: "no other pod is ready",
    endpoints: [
      { name: "flags-old", ready: false },
      { name: "flags-new", ready: false },
    ],
    moved: false,
  },
])("routing has moved when $name: $moved", async ({ endpoints, moved }) => {
  const paths: string[] = [];
  const observer = createFlagsEndpointObserver("flags-old", async (path) => {
    paths.push(path);
    return sliceList(endpoints);
  });
  expect(await observer()).toBe(moved);
  expect(paths).toEqual([
    "/apis/discovery.k8s.io/v1/namespaces/flags/endpointslices?labelSelector=kubernetes.io%2Fservice-name%3Dflags",
  ]);
});

test("a pod drains only behind the Service, with the projected token", () => {
  expect(drainFromEnv({})).toBeUndefined();
  expect(drainFromEnv({ FLAGS_POD_NAME: " " })).toBeUndefined();
  expect(() => drainFromEnv({ FLAGS_POD_NAME: "flags-old" })).toThrow(
    "FLAGS_POD_NAME requires FLAGS_INGRESS_IDENTITY_DIR",
  );
  expect(
    drainFromEnv({
      FLAGS_POD_NAME: "flags-old",
      FLAGS_INGRESS_IDENTITY_DIR: "/var/run/flags-ingress",
    })?.draining(),
  ).toBe(false);
});

/** A drain an outside test switches on, as SIGTERM does. */
function switchedDrain() {
  let draining = false;
  const seen: string[] = [];
  const drain: FlagsDrain = {
    draining: () => draining,
    observe: (path) => {
      seen.push(path);
    },
    untilDrained: async () => {
      draining = true;
    },
  };
  return { drain, seen };
}

test("a draining evaluation listener is unready and closes each connection after answering", async () => {
  const store = FlagStore.open(":memory:");
  try {
    store.seedFromInventory({ kind: "system", id: "seed" });
    const { drain, seen } = switchedDrain();
    const app = createFlagsEvaluationApp({ store, drain });
    const evaluate = async () =>
      app.request("/v1/evaluate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          deployment: "scout/prod",
          key: "dares_enabled",
          context: {},
        }),
      });

    const ready = await app.request("/readyz");
    expect(ready.status).toBe(200);
    const serving = await evaluate();
    expect(serving.status).toBe(200);
    expect(serving.headers.get("connection")).toBeNull();

    await drain.untilDrained();
    const readiness = await app.request("/readyz");
    expect(readiness.status).toBe(503);
    expect(await readiness.text()).toBe("draining");
    // Evaluation still answers while proxies catch up.
    const draining = await evaluate();
    expect(draining.status).toBe(200);
    expect(await draining.json()).toEqual({ enabled: expect.any(Boolean) });
    expect(draining.headers.get("connection")).toBe("close");
    const snapshot = await app.request("/v1/deployments/scout/prod/snapshot");
    expect(snapshot.status).toBe(200);
    expect(snapshot.headers.get("connection")).toBe("close");

    expect(seen).toEqual([
      "/readyz",
      "/v1/evaluate",
      "/readyz",
      "/v1/evaluate",
      "/v1/deployments/scout/prod/snapshot",
    ]);
  } finally {
    store.close();
  }
});

test("a draining management listener is unready and closes each connection after answering", async () => {
  const store = FlagStore.open(":memory:");
  try {
    const { drain } = switchedDrain();
    const app = createFlagsApp({
      store,
      drain,
      auth: {
        machineToken: "machine-secret",
        operatorLogins: [],
        trustedProxyAddresses: [],
        publicOrigin: "https://flags.example.test",
      },
    });
    const ready = await app.request("/readyz");
    expect(ready.status).toBe(200);
    await drain.untilDrained();
    const readiness = await app.request("/readyz");
    expect(readiness.status).toBe(503);
    const health = await app.request("/healthz");
    expect(health.status).toBe(200);
    expect(health.headers.get("connection")).toBe("close");
  } finally {
    store.close();
  }
});
