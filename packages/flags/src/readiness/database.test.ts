import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createFlagsEvaluationApp } from "@shepherdjerred/flags/app.ts";
import { createFlagsApp } from "@shepherdjerred/flags/app.test-support.ts";
import {
  createFlagsReadiness,
  createPostgresReadiness,
  describeCheckFailure,
} from "./database.ts";
import { FlagStore } from "@shepherdjerred/flags/store.ts";

beforeEach(() => {
  vi.spyOn(console, "warn").mockReturnValue();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const answers = (): Promise<unknown> => Promise.resolve();

/** A database whose answer each test controls. */
function fakeDatabase() {
  let answer = answers;
  let checks = 0;
  const readiness = createFlagsReadiness({
    check: () => {
      checks += 1;
      return answer();
    },
    timeoutMs: 20,
  });
  return {
    readiness,
    checks: () => checks,
    up: () => {
      answer = answers;
    },
    down: () => {
      answer = () => Promise.reject(new Error("ECONNREFUSED"));
    },
    /** Holds answers back until the returned release runs. */
    hang: () => {
      const gate = Promise.withResolvers<undefined>();
      answer = () => gate.promise;
      return () => {
        gate.resolve(undefined);
      };
    },
  };
}

test("readiness follows the database down and back up", async () => {
  const database = fakeDatabase();
  expect(await database.readiness.ready()).toBe(true);
  database.down();
  expect(await database.readiness.ready()).toBe(false);
  expect(await database.readiness.ready()).toBe(false);
  database.up();
  expect(await database.readiness.ready()).toBe(true);
  // One line per change, not one per probe.
  expect(
    vi
      .mocked(console.warn)
      .mock.calls.map(([line]) => JSON.parse(String(line))),
  ).toEqual([
    {
      message: "flags_database_unreachable",
      service: "flags",
      errorType: "Error",
    },
    { message: "flags_database_reachable", service: "flags" },
  ]);
});

test("a failure is described by class and codes, never by its message", () => {
  const tooMany = Object.assign(new Error("postgresql://flags:pw@db/flags"), {
    name: "PrismaClientKnownRequestError",
    code: "P2010",
    meta: {
      driverAdapterError: {
        cause: {
          kind: "TooManyConnections",
          originalCode: "53300",
          originalMessage: "too many connections for role flags",
        },
      },
    },
  });
  expect(describeCheckFailure(tooMany)).toEqual({
    errorType: "PrismaClientKnownRequestError",
    code: "P2010",
    kind: "TooManyConnections",
    sqlState: "53300",
  });
  expect(describeCheckFailure("postgresql://flags:pw@db/flags")).toEqual({
    errorType: "unknown",
  });
});

test("a refused PostgreSQL connection is logged by kind, without its address", async () => {
  const readiness = createPostgresReadiness(
    "postgresql://flags:hunter2@127.0.0.1:1/flags",
  );
  try {
    expect(await readiness.ready()).toBe(false);
    const line = String(vi.mocked(console.warn).mock.calls[0]?.[0]);
    expect(JSON.parse(line)).toMatchObject({
      message: "flags_database_unreachable",
      kind: "DatabaseNotReachable",
    });
    expect(line).not.toMatch(/hunter2|127\.0\.0\.1/u);
  } finally {
    await readiness.close();
  }
});

test("a database that does not answer is unready at the timeout, and probes never pile up on it", async () => {
  const database = fakeDatabase();
  const release = database.hang();
  expect(
    await Promise.all([
      database.readiness.ready(),
      database.readiness.ready(),
      database.readiness.ready(),
    ]),
  ).toEqual([false, false, false]);
  expect(await database.readiness.ready()).toBe(false);
  expect(database.checks()).toBe(1);
  expect(vi.mocked(console.warn).mock.calls).toEqual([
    [expect.stringContaining('"errorType":"timeout"')],
  ]);

  database.up();
  release();
  // The first probe takes the late answer; the next one asks again.
  expect(await database.readiness.ready()).toBe(true);
  expect(await database.readiness.ready()).toBe(true);
  expect(database.checks()).toBe(2);
});

test("both listeners report the database, and liveness never asks it", async () => {
  const store = FlagStore.open(":memory:");
  try {
    const database = fakeDatabase();
    const evaluation = createFlagsEvaluationApp({
      store,
      database: database.readiness,
    });
    const management = createFlagsApp({
      store,
      database: database.readiness,
      auth: {
        machineToken: "machine-secret",
        operatorLogins: [],
        trustedProxyAddresses: [],
        publicOrigin: "https://flags.example.test",
      },
    });
    const statuses = async (path: string) => {
      const responses = await Promise.all([
        evaluation.request(path),
        management.request(path),
      ]);
      return responses.map((response) => response.status);
    };
    expect(await statuses("/readyz")).toEqual([200, 200]);

    database.down();
    expect(await statuses("/readyz")).toEqual([503, 503]);
    const unready = await evaluation.request("/readyz");
    expect(await unready.text()).toBe("database unavailable");
    const asked = database.checks();
    expect(await statuses("/healthz")).toEqual([200, 200]);
    expect(database.checks()).toBe(asked);

    database.up();
    expect(await statuses("/readyz")).toEqual([200, 200]);
  } finally {
    store.close();
  }
});

test("a draining listener is unready without asking the database", async () => {
  const store = FlagStore.open(":memory:");
  try {
    const database = fakeDatabase();
    const app = createFlagsEvaluationApp({
      store,
      database: database.readiness,
      drain: {
        draining: () => true,
        observe: () => {
          // Requests are not counted here.
        },
        untilDrained: () => Promise.resolve(),
      },
    });
    const response = await app.request("/readyz");
    expect(response.status).toBe(503);
    expect(await response.text()).toBe("draining");
    expect(database.checks()).toBe(0);
  } finally {
    store.close();
  }
});
