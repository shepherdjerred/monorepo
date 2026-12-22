import { Context, heartbeat } from "@temporalio/activity";
import { MockActivityEnvironment } from "@temporalio/testing";
import { Registry } from "prom-client";
import { afterEach, describe, expect, it } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  register as defaultRegister,
  startMetricsServer,
  stopMetricsServer,
} from "#observability/metrics.ts";
import {
  createSlotWatchdog,
  FAST_ACTIVITY_ROLES,
  FAST_ROLE_UNHEALTHY_AFTER_MS,
  temporalWorkerSlotStarvationSeconds,
  unhealthyAfterMsForRole,
} from "./slot-watchdog.ts";

type Deferred<T = void> = {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
};

function createDeferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function readGaugeValue(
  registry: Registry,
  workerRole: string,
  taskQueue: string,
): Promise<number | undefined> {
  const json = await registry.getMetricsAsJSON();
  const metric = json.find(
    (entry) => entry.name === "temporal_worker_slot_starvation_seconds",
  );
  const sample = metric?.values.find(
    (value) =>
      value.labels["worker_role"] === workerRole &&
      value.labels["task_queue"] === taskQueue,
  );
  return sample?.value;
}

describe("slot-watchdog role thresholds", () => {
  it("enforces the 10-minute health threshold only on fast activity roles", () => {
    const fastRoles = [
      "delivery",
      "merge",
      "billing",
      "home",
      "streambot",
      "discord-archive",
    ] as const;
    expect([...FAST_ACTIVITY_ROLES].toSorted()).toEqual(
      [...fastRoles].toSorted(),
    );
    for (const role of fastRoles) {
      expect(unhealthyAfterMsForRole(role)).toBe(FAST_ROLE_UNHEALTHY_AFTER_MS);
      expect(unhealthyAfterMsForRole(role)).toBe(10 * 60 * 1000);
    }
    const observeOnlyRoles = [
      "agent",
      "control",
      "delivery-platform",
      "glitter-context",
      "infra",
      "maintenance",
      "media-files",
      "media-network",
      "promotion",
      "renovate-proposal",
      "repo",
      "reports",
      "scout",
    ] as const;
    for (const role of observeOnlyRoles) {
      expect(unhealthyAfterMsForRole(role)).toBeNull();
    }
  });

  it("registers temporal_worker_slot_starvation_seconds on the default registry", () => {
    expect(
      defaultRegister.getSingleMetric(
        "temporal_worker_slot_starvation_seconds",
      ),
    ).toBe(temporalWorkerSlotStarvationSeconds);
  });
});

describe("slot-watchdog activity tracking and healthz", () => {
  afterEach(async () => {
    await stopMetricsServer();
  });

  it("keeps /healthz 200 during normal activity execution and releases slots on throw", async () => {
    let nowMs = 1_000_000;
    const registry = new Registry();
    const watchdog = createSlotWatchdog({ now: () => nowMs, registry });
    const factory = watchdog.registerWorker({
      workerRole: "delivery",
      taskQueue: TASK_QUEUES.DELIVERY,
      maxConcurrent: 2,
    });

    // Idle for an hour before first activity: stays 200.
    nowMs += 60 * 60 * 1000;
    expect(watchdog.healthzResponse().status).toBe(200);

    // One of two slots occupied for 20 minutes: not saturated, stays 200.
    const slot1 = createDeferred<string>();
    const env1 = new MockActivityEnvironment(undefined, {
      interceptors: [factory],
    });
    const exec1 = env1.run(() => slot1.promise);
    nowMs += 20 * 60 * 1000;
    expect(watchdog.healthzResponse().status).toBe(200);
    expect(
      await readGaugeValue(registry, "delivery", TASK_QUEUES.DELIVERY),
    ).toBe(0);

    // Second slot starts and throws; slot is released cleanly.
    const env2 = new MockActivityEnvironment(undefined, {
      interceptors: [factory],
    });
    const exec2 = env2.run(() => Promise.reject(new Error("boom")));
    await expect(exec2).rejects.toThrow("boom");
    expect(watchdog.snapshots()[0]?.inFlight).toBe(1);
    expect(watchdog.healthzResponse().status).toBe(200);

    slot1.resolve("done");
    expect(await exec1).toBe("done");
    expect(watchdog.snapshots()[0]?.inFlight).toBe(0);
    expect(watchdog.healthzResponse().status).toBe(200);
  });

  it("stays 200 when saturated slots make progress via heartbeats or completions", async () => {
    let nowMs = 2_000_000;
    const registry = new Registry();
    const watchdog = createSlotWatchdog({ now: () => nowMs, registry });
    const factory = watchdog.registerWorker({
      workerRole: "delivery",
      taskQueue: TASK_QUEUES.DELIVERY,
      maxConcurrent: 2,
    });

    // Saturate after a long idle period — clock starts at saturation, not boot.
    nowMs += 30 * 60 * 1000;
    const heartbeats: unknown[] = [];
    const env1 = new MockActivityEnvironment(undefined, {
      interceptors: [factory],
    });
    env1.on("heartbeat", (details: unknown) => {
      heartbeats.push(details);
    });
    const env2 = new MockActivityEnvironment(undefined, {
      interceptors: [factory],
    });
    const step1 = createDeferred();
    const step2 = createDeferred();
    const slot1Done = createDeferred();
    const slot2 = createDeferred();

    const p1 = env1.run(async () => {
      await step1.promise;
      Context.current().heartbeat({ step: "context" });
      await step2.promise;
      heartbeat({ step: "helper" });
      await slot1Done.promise;
    });
    const p2 = env2.run(() => slot2.promise);
    expect(watchdog.healthzResponse().status).toBe(200);

    // Advance 9 minutes (< 10m threshold) -> still 200, gauge reports 540s.
    nowMs += 9 * 60 * 1000;
    expect(watchdog.healthzResponse().status).toBe(200);
    expect(
      await readGaugeValue(registry, "delivery", TASK_QUEUES.DELIVERY),
    ).toBe(540);

    // Context.current().heartbeat() refreshes lastProgressAt and forwards payload.
    step1.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(heartbeats).toEqual([{ step: "context" }]);
    expect(
      await readGaugeValue(registry, "delivery", TASK_QUEUES.DELIVERY),
    ).toBe(0);

    // Advance another 9 minutes (18 minutes total saturated, 9m since heartbeat) -> still 200!
    nowMs += 9 * 60 * 1000;
    expect(watchdog.healthzResponse().status).toBe(200);

    // Standalone heartbeat() helper also refreshes lastProgressAt.
    step2.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(heartbeats).toEqual([{ step: "context" }, { step: "helper" }]);
    expect(
      await readGaugeValue(registry, "delivery", TASK_QUEUES.DELIVERY),
    ).toBe(0);

    // Completing slot2 and starting slot3 also counts as progress.
    nowMs += 9 * 60 * 1000;
    slot2.resolve();
    await p2;
    const slot3 = createDeferred();
    const env3 = new MockActivityEnvironment(undefined, {
      interceptors: [factory],
    });
    const p3 = env3.run(() => slot3.promise);
    nowMs += 9 * 60 * 1000;
    expect(watchdog.healthzResponse().status).toBe(200);

    slot1Done.resolve();
    slot3.resolve();
    await Promise.all([p1, p3]);
    expect(
      await readGaugeValue(registry, "delivery", TASK_QUEUES.DELIVERY),
    ).toBe(0);
  });
});

describe("slot-watchdog starvation detection and HTTP server", () => {
  afterEach(async () => {
    await stopMetricsServer();
  });

  it("flips /healthz to 503 with starved JSON and positive gauge after threshold, then recovers when a slot finishes", async () => {
    let nowMs = 3_000_000;
    const registry = new Registry();
    const watchdog = createSlotWatchdog({ now: () => nowMs, registry });
    const factory = watchdog.registerWorker({
      workerRole: "merge",
      taskQueue: TASK_QUEUES.MERGE,
      maxConcurrent: 1,
    });

    const wedged = createDeferred();
    const env = new MockActivityEnvironment(undefined, {
      interceptors: [factory],
    });
    const run = env.run(() => wedged.promise);

    nowMs += FAST_ROLE_UNHEALTHY_AFTER_MS + 30_000;
    const response = watchdog.healthzResponse();
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      status: "starved",
      workerRole: "merge",
      taskQueue: TASK_QUEUES.MERGE,
      inFlight: 1,
      maxConcurrent: 1,
      stalledForMs: 630_000,
    });
    expect(await readGaugeValue(registry, "merge", TASK_QUEUES.MERGE)).toBe(
      630,
    );

    // If the slot eventually completes before kubelet restarts it, health recovers.
    wedged.resolve();
    await run;
    expect(watchdog.healthzResponse().status).toBe(200);
    expect(await readGaugeValue(registry, "merge", TASK_QUEUES.MERGE)).toBe(0);
  });

  it("emits starvation metric for observe-only roles while keeping /healthz 200", async () => {
    let nowMs = 4_000_000;
    const registry = new Registry();
    const watchdog = createSlotWatchdog({ now: () => nowMs, registry });
    const factory = watchdog.registerWorker({
      workerRole: "agent",
      taskQueue: TASK_QUEUES.AGENT_TASK,
      maxConcurrent: 1,
    });

    const longJob = createDeferred();
    const env = new MockActivityEnvironment(undefined, {
      interceptors: [factory],
    });
    const run = env.run(() => longJob.promise);

    nowMs += 45 * 60 * 1000;
    const response = watchdog.healthzResponse();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("ok\n");
    expect(
      await readGaugeValue(registry, "agent", TASK_QUEUES.AGENT_TASK),
    ).toBe(2700);
    expect(watchdog.snapshots()[0]?.starved).toBe(false);

    longJob.resolve();
    await run;
  });

  it("serves /healthz 200 -> 503 JSON through startMetricsServer", async () => {
    let nowMs = 5_000_000;
    const registry = new Registry();
    const watchdog = createSlotWatchdog({ now: () => nowMs, registry });
    const factory = watchdog.registerWorker({
      workerRole: "billing",
      taskQueue: TASK_QUEUES.BILLING,
      maxConcurrent: 1,
    });

    const previousPort = Bun.env["APP_METRICS_PORT"];
    Bun.env["APP_METRICS_PORT"] = "0";
    try {
      const port = startMetricsServer(() => watchdog.healthzResponse());
      const baseUrl = `http://127.0.0.1:${String(port)}`;

      const okRes = await fetch(`${baseUrl}/healthz`);
      expect(okRes.status).toBe(200);
      expect(await okRes.text()).toBe("ok\n");

      const wedged = createDeferred();
      const env = new MockActivityEnvironment(undefined, {
        interceptors: [factory],
      });
      const run = env.run(() => wedged.promise);
      nowMs += FAST_ROLE_UNHEALTHY_AFTER_MS;

      const starvedRes = await fetch(`${baseUrl}/healthz`);
      expect(starvedRes.status).toBe(503);
      expect(await starvedRes.json()).toEqual({
        status: "starved",
        workerRole: "billing",
        taskQueue: TASK_QUEUES.BILLING,
        inFlight: 1,
        maxConcurrent: 1,
        stalledForMs: FAST_ROLE_UNHEALTHY_AFTER_MS,
      });

      const metricsRes = await fetch(`${baseUrl}/metrics`);
      expect(metricsRes.status).toBe(200);
      expect(await metricsRes.text()).toContain(
        "temporal_worker_slot_starvation_seconds",
      );

      wedged.resolve();
      await run;
    } finally {
      if (previousPort === undefined) {
        delete Bun.env["APP_METRICS_PORT"];
      } else {
        Bun.env["APP_METRICS_PORT"] = previousPort;
      }
    }
  });
});
