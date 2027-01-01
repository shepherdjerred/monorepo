import { beforeEach, describe, expect, test, vi } from "vitest";
import type { ScoutTemporalQueueClass } from "#src/configuration/runtime-role.ts";
import { createScoutTemporalActivityGroups } from "#src/temporal/activities.ts";
import {
  ScoutTemporalSupervisor,
  TRANSIENT_TRANSPORT_ESCALATION_ATTEMPTS,
} from "#src/temporal/supervisor.ts";
import { scoutTemporalConnected } from "#src/metrics/platform/temporal.ts";

type FakeWorker = {
  getState: () => string;
  run: () => Promise<void>;
  shutdown: () => void;
};
type FakeRuntime = {
  workers: FakeWorker[];
  optionalWorkers: FakeWorker[];
  client: Record<string, never>;
};
const mocks = vi.hoisted(() => ({
  create:
    vi.fn<
      (
        options: unknown,
        queues: ReadonlySet<ScoutTemporalQueueClass>,
      ) => Promise<FakeRuntime>
    >(),
  close: vi.fn<(runtime: FakeRuntime) => Promise<void>>(),
  stop: vi.fn<
    (runtime: FakeRuntime, runs: readonly Promise<void>[]) => Promise<void>
  >(),
  captureException: vi.fn(),
}));
vi.mock("@sentry/bun", () => ({
  captureException: mocks.captureException,
}));
vi.mock("#src/temporal/connected-runtime.ts", () => ({
  createConnectedRuntime: mocks.create,
  closeConnectedRuntime: mocks.close,
  stopConnectedRuntime: mocks.stop,
  reconnectDelayMs: () => 0,
}));

function runtime(queues: ReadonlySet<ScoutTemporalQueueClass>): FakeRuntime {
  const stopped = Promise.withResolvers<undefined>();
  let state = "RUNNING";
  return {
    client: {},
    optionalWorkers: [],
    workers: queues.has("gateway")
      ? [
          {
            getState: () => state,
            run: () => stopped.promise,
            shutdown: () => {
              state = "STOPPED";
              stopped.resolve(undefined);
            },
          },
        ]
      : [],
  };
}

function supervisor() {
  return new ScoutTemporalSupervisor({
    address: "127.0.0.1:7233",
    namespace: "beta",
    stage: "beta",
    activities: createScoutTemporalActivityGroups(),
    callGraphTracing: false,
    metrics: undefined,
    workers: [],
    deferredWorkers: ["gateway"],
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.create.mockImplementation(async (_options, queues) => runtime(queues));
  mocks.close.mockResolvedValue();
  mocks.stop.mockImplementation(async (active, runs) => {
    for (const worker of active.workers) worker.shutdown();
    await Promise.all(runs);
  });
});

describe("gateway deferred worker startup", () => {
  test("widens an already connected client-only runtime once Discord is ready", async () => {
    const subject = supervisor();
    try {
      await vi.waitFor(() => expect(subject.readClient()).toBeDefined());
      expect(mocks.create.mock.calls[0]?.[1].size).toBe(0);
      subject.enableDeferredWorkers();
      await vi.waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
      expect(mocks.create.mock.calls[1]?.[1]).toEqual(new Set(["gateway"]));
      expect(mocks.stop).toHaveBeenCalledTimes(1);
      subject.enableDeferredWorkers();
      await Bun.sleep(10);
      expect(mocks.create).toHaveBeenCalledTimes(2);
    } finally {
      await subject.shutdown();
    }
  });

  test("discards a narrow connection that completes after Discord becomes ready", async () => {
    const connecting = Promise.withResolvers<FakeRuntime>();
    mocks.create.mockImplementationOnce(async () => connecting.promise);
    const subject = supervisor();
    try {
      subject.enableDeferredWorkers();
      connecting.resolve(runtime(new Set<ScoutTemporalQueueClass>()));
      await vi.waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
      expect(mocks.close).toHaveBeenCalledTimes(1);
      expect(mocks.create.mock.calls[1]?.[1]).toEqual(new Set(["gateway"]));
      await Bun.sleep(10);
      expect(mocks.create).toHaveBeenCalledTimes(2);
    } finally {
      await subject.shutdown();
    }
  });
});

function transportRefusedError(): Error {
  const error = new Error(
    'tonic::transport::Error(Transport, ConnectError(ConnectError("tcp connect error", 10.108.248.159:7233, Os { code: 111, kind: ConnectionRefused, message: "Connection refused" })))',
  );
  error.name = "TransportError";
  return error;
}

describe("transient Temporal reconnect suppression", () => {
  test("suppresses Sentry during brief TransportError reconnect attempts and recovers", async () => {
    mocks.create
      .mockRejectedValueOnce(transportRefusedError())
      .mockRejectedValueOnce(transportRefusedError())
      .mockResolvedValueOnce(runtime(new Set<ScoutTemporalQueueClass>()));

    const subject = supervisor();
    try {
      await vi.waitFor(() => expect(subject.readClient()).toBeDefined());
      expect(mocks.create).toHaveBeenCalledTimes(3);
      expect(mocks.captureException).not.toHaveBeenCalled();
      const connectedMetric = await scoutTemporalConnected.get();
      expect(connectedMetric.values[0]?.value).toBe(1);
    } finally {
      await subject.shutdown();
    }
  });

  test("escalates TransportError to Sentry once consecutiveFailures reaches threshold", async () => {
    const sustained = transportRefusedError();
    for (let i = 0; i < TRANSIENT_TRANSPORT_ESCALATION_ATTEMPTS; i += 1) {
      mocks.create.mockRejectedValueOnce(sustained);
    }
    mocks.create.mockResolvedValueOnce(
      runtime(new Set<ScoutTemporalQueueClass>()),
    );

    const subject = supervisor();
    try {
      await vi.waitFor(() => expect(subject.readClient()).toBeDefined());
      expect(mocks.captureException).toHaveBeenCalledTimes(1);
      expect(mocks.captureException).toHaveBeenCalledWith(sustained, {
        tags: { source: "temporal-supervisor" },
        extra: {
          attempt: TRANSIENT_TRANSPORT_ESCALATION_ATTEMPTS,
          consecutiveFailures: TRANSIENT_TRANSPORT_ESCALATION_ATTEMPTS,
          namespace: "beta",
        },
      });
    } finally {
      await subject.shutdown();
    }
  });

  test("reports non-transport supervisor errors to Sentry on the first attempt", async () => {
    const configError = new Error("Invalid workflow bundle");
    mocks.create
      .mockRejectedValueOnce(configError)
      .mockResolvedValueOnce(runtime(new Set<ScoutTemporalQueueClass>()));

    const subject = supervisor();
    try {
      await vi.waitFor(() => expect(subject.readClient()).toBeDefined());
      expect(mocks.captureException).toHaveBeenCalledTimes(1);
      expect(mocks.captureException).toHaveBeenCalledWith(configError, {
        tags: { source: "temporal-supervisor" },
        extra: {
          attempt: 1,
          consecutiveFailures: 1,
          namespace: "beta",
        },
      });
    } finally {
      await subject.shutdown();
    }
  });
});
