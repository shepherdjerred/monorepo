import { Pool } from "pg";
import { expect, test, vi } from "vitest";
import type { ReadRecoveryEvent } from "@shepherdjerred/flags/store-shared.ts";
import { createReadRecovery, isLostConnection } from "./read-recovery.ts";

const limits = { firstAttemptMs: 40, totalMs: 240, pauseMs: 60_000 };
/** Never connects: these reads do not use it. */
const recovery = (
  observer?: (event: ReadRecoveryEvent) => void,
  pauseMs = limits.pauseMs,
) => {
  const { run, observe } = createReadRecovery(new Pool(), {
    ...limits,
    pauseMs,
  });
  if (observer !== undefined) observe(observer);
  return run;
};
const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });
const never = () => Promise.withResolvers<string>().promise;

/** What Prisma throws when the driver reported SQLSTATE `sqlState`. */
function databaseError(sqlState: string): Error {
  return Object.assign(new Error("Raw query failed"), {
    code: "P2010",
    meta: {
      driverAdapterError: {
        cause: { kind: "postgres", originalCode: sqlState },
      },
    },
  });
}

test.each([
  new Error("Query read timeout"),
  new Error("Connection terminated unexpectedly"),
  Object.assign(new Error("Server has closed the connection."), {
    code: "P1017",
  }),
  databaseError("57P01"),
])("a read whose connection was lost runs once more: %s", async (error) => {
  const read = vi
    .fn<() => Promise<string>>()
    .mockRejectedValueOnce(error)
    .mockResolvedValueOnce("answer");
  expect(await recovery()(read)).toBe("answer");
  expect(read).toHaveBeenCalledTimes(2);
});

test.each([
  // Cancelled by `statement_timeout`: PostgreSQL is there, and busy.
  databaseError("57014"),
  databaseError("42P01"),
  new Error("connect ECONNREFUSED 10.0.0.1:5432"),
  new Error("timeout exceeded when trying to connect"),
])("a read that failed for another reason does not: %s", async (error) => {
  const read = vi.fn<() => Promise<string>>().mockRejectedValue(error);
  await expect(recovery()(read)).rejects.toBe(error);
  expect(read).toHaveBeenCalledTimes(1);
  expect(isLostConnection(error)).toBe(false);
});

test("a read that loses its connection twice fails", async () => {
  const error = new Error("Connection terminated unexpectedly");
  const read = vi.fn<() => Promise<string>>().mockRejectedValue(error);
  await expect(recovery()(read)).rejects.toBe(error);
  expect(read).toHaveBeenCalledTimes(2);
});

test("without any answer, a read fails within both limits and says why", async () => {
  const read = vi.fn(never);
  const startedAt = performance.now();
  await expect(recovery()(read)).rejects.toThrow(
    "PostgreSQL did not answer a read in",
  );
  expect(read).toHaveBeenCalledTimes(2);
  expect(performance.now() - startedAt).toBeGreaterThanOrEqual(230);
});

test("the first attempt timing out later does not end the second", async () => {
  const first = Promise.withResolvers<string>();
  const second = Promise.withResolvers<string>();
  const read = vi
    .fn<() => Promise<string>>()
    .mockReturnValueOnce(first.promise)
    .mockImplementationOnce(() => {
      first.reject(new Error("Query read timeout"));
      setTimeout(() => {
        second.resolve("answer");
      }, 20);
      return second.promise;
    });
  expect(await recovery()(read)).toBe("answer");
});

test("a slow first attempt still counts when it answers before the second", async () => {
  const slow = Promise.withResolvers<string>();
  const read = vi
    .fn<() => Promise<string>>()
    .mockReturnValueOnce(slow.promise)
    .mockImplementationOnce(() => {
      slow.resolve("slow answer");
      return never();
    });
  expect(await recovery()(read)).toBe("slow answer");
});

/** A read that a slow database answers after 80 ms, twice `firstAttemptMs`. */
const slowRead = () =>
  vi.fn(async () => {
    await sleep(80);
    return "slow answer";
  });

test("a slow database is asked twice once, not for every read", async () => {
  const events: ReadRecoveryEvent[] = [];
  const recovering = recovery((event) => events.push(event));
  const read = slowRead();
  expect(await recovering(read)).toBe("slow answer");
  expect(read).toHaveBeenCalledTimes(2);
  for (let count = 0; count < 3; count += 1) {
    expect(await recovering(read)).toBe("slow answer");
  }
  expect(read).toHaveBeenCalledTimes(5);
  expect(events).toEqual([{ kind: "retry", outcome: "slow" }]);
});

test("an unanswered read is repeated again after the pause", async () => {
  const recovering = recovery(undefined, 20);
  const read = slowRead();
  await recovering(read);
  await sleep(100);
  await recovering(read);
  expect(read).toHaveBeenCalledTimes(4);
});

test("after a repeat got no answer either, reads are not repeated", async () => {
  const events: ReadRecoveryEvent[] = [];
  const recovering = recovery((event) => events.push(event));
  const read = vi.fn(never);
  await expect(recovering(read)).rejects.toThrow("did not answer");
  await expect(recovering(read)).rejects.toThrow("did not answer");
  expect(read).toHaveBeenCalledTimes(3);
  expect(events).toEqual([{ kind: "retry", outcome: "failed" }]);
});

test("a lost connection is replaced even during the pause", async () => {
  const events: ReadRecoveryEvent[] = [];
  const recovering = recovery((event) => events.push(event));
  await recovering(slowRead());
  const read = vi
    .fn<() => Promise<string>>()
    .mockRejectedValueOnce(new Error("Query read timeout"))
    .mockResolvedValueOnce("answer");
  expect(await recovering(read)).toBe("answer");
  expect(events.at(-1)).toEqual({ kind: "retry", outcome: "answered" });
});
