import { expect, test } from "vitest";
import { Prisma } from "#generated/prisma/client.ts";
import {
  CONFLICT_ATTEMPTS,
  conflictWaitMs,
  FIRST_CONFLICT_WAIT_MS,
  isRetryableTransaction,
  MAX_CONFLICT_WAIT_MS,
  retryConflicts,
} from "./locks.ts";

function prismaError(
  code: string,
  meta?: Record<string, unknown>,
): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError(`Prisma error ${code}`, {
    code,
    clientVersion: "test",
    ...(meta === undefined ? {} : { meta }),
  });
}

test.each([
  { label: "P2034 write conflict", error: prismaError("P2034") },
  { label: "P2002 unique race", error: prismaError("P2002") },
  {
    label: "P2010 meta.code 40001 serialization failure",
    error: prismaError("P2010", { code: "40001" }),
  },
  {
    label: "P2010 meta.code 40P01 deadlock",
    error: prismaError("P2010", { code: "40P01" }),
  },
  {
    label: "P2010 driverAdapterError originalCode 40001",
    error: prismaError("P2010", {
      code: "N/A",
      driverAdapterError: {
        cause: { kind: "postgres", originalCode: "40001" },
      },
    }),
  },
  {
    label: "P2010 driverAdapterError originalCode 40P01",
    error: prismaError("P2010", {
      driverAdapterError: {
        cause: { kind: "postgres", originalCode: "40P01" },
      },
    }),
  },
  {
    label: "P2010 driverAdapterError cause.code 40001",
    error: prismaError("P2010", {
      driverAdapterError: {
        cause: { kind: "postgres", code: "40001" },
      },
    }),
  },
  {
    label: "P2010 driverAdapterError cause.code 40P01",
    error: prismaError("P2010", {
      driverAdapterError: {
        cause: { kind: "postgres", code: "40P01" },
      },
    }),
  },
  {
    label: "P2010 driverAdapterError TransactionWriteConflict",
    error: prismaError("P2010", {
      driverAdapterError: {
        cause: { kind: "TransactionWriteConflict" },
      },
    }),
  },
  {
    label: "P2010 driverAdapterError DeadlockDetected",
    error: prismaError("P2010", {
      driverAdapterError: {
        cause: { kind: "DeadlockDetected" },
      },
    }),
  },
  {
    label: "P2010 driverAdapterError TransactionDeadlock",
    error: prismaError("P2010", {
      driverAdapterError: {
        cause: { kind: "TransactionDeadlock" },
      },
    }),
  },
])("isRetryableTransaction matches $label", ({ error }) => {
  expect(isRetryableTransaction(error)).toBe(true);
});

test.each([
  { label: "P2010 without meta", error: prismaError("P2010") },
  {
    label: "P2010 with non-retryable SQLSTATE 42P01",
    error: prismaError("P2010", { code: "42P01" }),
  },
  {
    label: "P2010 with ForeignKeyConstraintViolation",
    error: prismaError("P2010", {
      driverAdapterError: {
        cause: { kind: "ForeignKeyConstraintViolation", originalCode: "23503" },
      },
    }),
  },
  { label: "P2025 record not found", error: prismaError("P2025") },
  { label: "plain Error", error: new Error("serialization failure") },
  { label: "null", error: null },
])("isRetryableTransaction rejects $label", ({ error }) => {
  expect(isRetryableTransaction(error)).toBe(false);
});

test("retryConflicts retries up to 8 attempts with capped exponential 50%-100% jitter", async () => {
  expect(CONFLICT_ATTEMPTS).toBe(8);
  expect(FIRST_CONFLICT_WAIT_MS).toBe(50);
  expect(MAX_CONFLICT_WAIT_MS).toBe(2000);

  const conflict = prismaError("P2010", {
    driverAdapterError: { cause: { originalCode: "40001" } },
  });
  const maxWaits: number[] = [];
  let maxAttempts = 0;
  await expect(
    retryConflicts(
      () => {
        maxAttempts++;
        return Promise.reject(conflict);
      },
      {
        sleep: async (ms) => {
          maxWaits.push(ms);
        },
        random: () => 1,
      },
    ),
  ).rejects.toBe(conflict);
  expect(maxAttempts).toBe(8);
  expect(maxWaits).toEqual([50, 100, 200, 400, 800, 1600, 2000]);

  const minWaits = Array.from({ length: CONFLICT_ATTEMPTS - 1 }, (_, index) =>
    conflictWaitMs(index + 1, () => 0),
  );
  expect(minWaits).toEqual([25, 50, 100, 200, 400, 800, 1000]);
});

test("retryConflicts stops on first success and does not retry non-retryable errors", async () => {
  const deadlock = prismaError("P2010", { code: "40P01" });
  const sleeps: number[] = [];
  let attempts = 0;
  const value = await retryConflicts(
    () => {
      attempts++;
      if (attempts < 3) return Promise.reject(deadlock);
      return Promise.resolve("ok");
    },
    {
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
    },
  );
  expect(value).toBe("ok");
  expect(attempts).toBe(3);
  expect(sleeps).toEqual([37.5, 75]);

  const fatal = new Error("contract broken");
  let fatalAttempts = 0;
  await expect(
    retryConflicts(
      () => {
        fatalAttempts++;
        return Promise.reject(fatal);
      },
      {
        sleep: async () => {
          throw new Error("should not sleep");
        },
      },
    ),
  ).rejects.toBe(fatal);
  expect(fatalAttempts).toBe(1);
});
