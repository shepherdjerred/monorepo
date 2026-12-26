import { expect, test } from "vitest";
import { errorDiagnostics } from "@shepherdjerred/bugsink-config/diagnostics";

const failure = (message: string, fields: object, cause?: unknown) =>
  Object.assign(new Error(message, { cause }), fields);

test.each([
  [
    "Prisma with PostgreSQL's code from the driver adapter",
    failure("query failed", {
      code: "P2010",
      meta: { driverAdapterError: { cause: { originalCode: "40P01" } } },
    }),
    { prismaCode: "P2010", postgresCode: "40P01" },
  ],
  [
    "Bun's SQL client",
    failure("missing", { code: "ERR_POSTGRES_SERVER_ERROR", errno: "42P01" }),
    { postgresCode: "42P01", errorCode: "ERR_POSTGRES_SERVER_ERROR" },
  ],
  [
    "node-postgres",
    failure("canceled", { code: "57014", severity: "ERROR" }),
    { postgresCode: "57014" },
  ],
  [
    "an upstream status over a network cause",
    failure(
      "bad gateway",
      { status: 502 },
      failure("x", { code: "ECONNRESET" }),
    ),
    { httpStatus: "502", errorCode: "ECONNRESET" },
  ],
  [
    "SQLite",
    failure("locked", { code: "SQLITE_BUSY", errno: 5 }),
    { sqliteCode: "SQLITE_BUSY", sqliteErrno: "5" },
  ],
  [
    "a process inside an AggregateError",
    new AggregateError(
      [new Error("a"), failure("php", { exitCode: 255 })],
      "both failed",
    ),
    { exitCode: "255" },
  ],
  ["an ordinary error", new Error("plain"), {}],
  ["a thrown string", "boom", {}],
])("reads codes from %s", (_name, error, tags) => {
  expect(errorDiagnostics(error)).toEqual(tags);
});

test("a cause that points at itself ends", () => {
  const error = new Error("loop");
  error.cause = error;
  expect(errorDiagnostics(error)).toEqual({});
});
