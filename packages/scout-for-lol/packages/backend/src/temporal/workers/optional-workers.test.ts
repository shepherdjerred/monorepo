import { beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  create:
    vi.fn<
      (options: {
        taskQueue: string;
        shutdownGraceTime: number;
        shutdownForceTime: number;
      }) => Promise<Record<string, unknown>>
    >(),
  captureException: vi.fn(),
}));
vi.mock("@sentry/bun", () => ({ captureException: mocks.captureException }));
vi.mock("@temporalio/worker", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  NativeConnection: {
    connect: async () => ({ close: async () => await Promise.resolve() }),
  },
  Runtime: { install: () => null },
  Worker: { create: mocks.create },
}));
vi.mock("@temporalio/client", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  Connection: {
    connect: async () => ({ close: async () => await Promise.resolve() }),
  },
}));
import { personalStoreProblems } from "#src/metrics/reports/report-lake.ts";
import { registry } from "#src/metrics/registry.ts";
import { createScoutTemporalActivityGroups } from "#src/temporal/activities.ts";
import { ScoutTemporalSupervisor } from "#src/temporal/supervisor.ts";

const PERSONAL = "scout-beta-personal-store";
const broken = new Error("no such queue");

/** Runs until it is shut down, or until `breaks` rejects. */
function fakeWorker(taskQueue: string, breaks?: Promise<undefined>) {
  const stopped = Promise.withResolvers<undefined>();
  let state = "INITIALIZED";
  return {
    options: { taskQueue },
    getState: () => state,
    run: async () => {
      state = "RUNNING";
      try {
        await Promise.race([stopped.promise, ...(breaks ? [breaks] : [])]);
        state = "STOPPED";
      } catch (error: unknown) {
        state = "FAILED";
        throw error;
      }
    },
    shutdown: () => {
      stopped.resolve(undefined);
    },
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
    workers: ["interactive", "lake"],
    deferredWorkers: [],
  });
}

/** Every worker the process creates, in order; `breaking` may reject `breaks`. */
function trackWorkers(breaking?: string) {
  const breaks = Promise.withResolvers<undefined>();
  const workers: ReturnType<typeof fakeWorker>[] = [];
  mocks.create.mockImplementation(async ({ taskQueue }) => {
    const first = workers.every(
      (worker) => worker.options.taskQueue !== taskQueue,
    );
    const worker = fakeWorker(
      taskQueue,
      first && taskQueue === breaking ? breaks.promise : undefined,
    );
    workers.push(worker);
    return worker;
  });
  return { breaks, workers };
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("the personal store's worker, in a process that does other work", () => {
  test("the process connects when that worker can't start", async () => {
    mocks.create.mockImplementation(async ({ taskQueue }) => {
      if (taskQueue === PERSONAL) throw broken;
      return fakeWorker(taskQueue);
    });
    const subject = supervisor();
    try {
      await vi.waitFor(() => expect(subject.readClient()).toBeDefined());
      expect(
        mocks.create.mock.calls.map(([options]) => options.taskQueue),
      ).toEqual([
        "scout-beta-interactive",
        "scout-beta-interactive-probe",
        "scout-beta-lake",
        "scout-beta-lake-probe",
        PERSONAL,
      ]);
      expect(mocks.captureException).toHaveBeenCalledExactlyOnceWith(
        broken,
        expect.objectContaining({ extra: { taskQueue: PERSONAL } }),
      );
    } finally {
      await subject.shutdown();
    }
  });

  test("the other workers keep running when that worker breaks later", async () => {
    const { breaks, workers } = trackWorkers(PERSONAL);
    const stateOf = (queue: string) =>
      workers.find((worker) => worker.options.taskQueue === queue)?.getState();
    const subject = supervisor();
    try {
      await vi.waitFor(() => expect(subject.readClient()).toBeDefined());
      const client = subject.readClient();
      breaks.reject(broken);
      await vi.waitFor(() => expect(mocks.captureException).toHaveBeenCalled());
      await new Promise((resolve) => setImmediate(resolve));
      expect(stateOf(PERSONAL)).toBe("FAILED");
      expect(stateOf("scout-beta-lake")).toBe("RUNNING");
      expect(stateOf("scout-beta-interactive")).toBe("RUNNING");
      expect(subject.readClient()).toBe(client);
    } finally {
      await subject.shutdown();
    }
  });

  test("the others still share one fate: when one breaks, all are rebuilt", async () => {
    const { breaks, workers } = trackWorkers("scout-beta-lake");
    const sleep = vi.spyOn(Bun, "sleep").mockResolvedValue();
    const subject = supervisor();
    try {
      await vi.waitFor(() => expect(subject.readClient()).toBeDefined());
      const client = subject.readClient();
      breaks.reject(broken);
      await vi.waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(10));
      await vi.waitFor(() => expect(subject.readClient()).toBeDefined());
      expect(subject.readClient()).not.toBe(client);
      const state = (worker: ReturnType<typeof fakeWorker>) => [
        worker.options.taskQueue,
        worker.getState(),
      ];
      expect(workers.slice(0, 5).map((worker) => state(worker))).toEqual([
        ["scout-beta-interactive", "STOPPED"],
        ["scout-beta-interactive-probe", "STOPPED"],
        ["scout-beta-lake", "FAILED"],
        ["scout-beta-lake-probe", "STOPPED"],
        [PERSONAL, "STOPPED"],
      ]);
      expect(workers.slice(5).map((worker) => worker.getState())).toEqual(
        Array.from({ length: 5 }, () => "RUNNING"),
      );
      expect(mocks.captureException).toHaveBeenCalledExactlyOnceWith(
        broken,
        expect.objectContaining({ tags: { source: "temporal-supervisor" } }),
      );
      expect(sleep).toHaveBeenCalledExactlyOnceWith(5000);
    } finally {
      sleep.mockRestore();
      await subject.shutdown();
    }
  });

  test("only that worker gets the short stop", async () => {
    trackWorkers();
    const subject = supervisor();
    await vi.waitFor(() => expect(subject.readClient()).toBeDefined());
    await subject.shutdown();
    const limits = new Map(
      mocks.create.mock.calls.map(([options]) => [
        options.taskQueue,
        [options.shutdownGraceTime, options.shutdownForceTime],
      ]),
    );
    expect(limits.get(PERSONAL)).toEqual([1000, 5000]);
    limits.delete(PERSONAL);
    expect([...limits.values()]).toEqual(
      Array.from({ length: 4 }, () => [20_000, 25_000]),
    );
  });

  test("a stop also stops that worker", async () => {
    const { workers } = trackWorkers();
    const subject = supervisor();
    await vi.waitFor(() => expect(subject.readClient()).toBeDefined());
    await subject.shutdown();
    expect(workers.map((worker) => worker.getState())).toEqual(
      workers.map(() => "STOPPED"),
    );
    expect(workers).toHaveLength(5);
  });

  test("no job has run, so its metrics have no series to alert on", async () => {
    const text = await registry.metrics();
    expect(personalStoreProblems).toBeDefined();
    expect(text).toContain("# TYPE scout_personal_store_problems gauge");
    expect(text).not.toMatch(/^scout_personal_store_/mu);
  });
});
