import type { Context } from "hono";
import { routePath } from "hono/route";
import { z } from "zod";
import type { Principal } from "#shared/contract.ts";

/**
 * Prisma error codes whose cause is the database connection or a transaction
 * the database could not run to completion, not the request: retrying the
 * same request can succeed. Everything else stays an internal failure.
 *
 * - P1001/P1002/P1008/P1017: the server was unreachable, timed out or closed
 *   the connection (a restart, a failover, an overloaded pod).
 * - P2024: no connection became free from the pool in time.
 * - P2028: the interactive transaction expired or could not start in time.
 * - P2034: the transaction lost a write conflict or deadlock.
 */
export const TRANSIENT_DATABASE_CODES: ReadonlySet<string> = new Set([
  "P1001",
  "P1002",
  "P1008",
  "P1017",
  "P2024",
  "P2028",
  "P2034",
]);

/** Closed set of Prometheus label values for transient database failures. */
export const TRANSIENT_DATABASE_FAILURE_REASONS = [
  "pool_timeout",
  "connection_closed",
  "database_unavailable",
  "transaction_timeout",
  "serialization_conflict",
] as const;

export type TransientDatabaseFailureReason =
  (typeof TRANSIENT_DATABASE_FAILURE_REASONS)[number];

/** Prisma's known request errors carry a `P####` code; nothing else does. */
const PrismaFailureSchema = z.object({
  code: z.string().regex(/^P\d{4}$/u),
  meta: z.unknown().optional(),
});

const PG_UNAVAILABLE_SQLSTATES: ReadonlySet<string> = new Set([
  "57P01", // admin_shutdown
  "57P02", // crash_shutdown
  "57P03", // cannot_connect_now
  "08001", // sqlclient_unable_to_establish_sqlconnection
  "08003", // connection_does_not_exist
  "08006", // connection_failure
]);

const SOCKET_CLOSED_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "EPIPE",
]);

const SOCKET_UNAVAILABLE_CODES: ReadonlySet<string> = new Set([
  "ECONNREFUSED",
  "ETIMEDOUT",
]);

/** A unique-constraint violation (P2002) is a conflict the caller can act on. */
export function isUniqueViolation(error: unknown) {
  const parsed = PrismaFailureSchema.safeParse(error);
  return parsed.success && parsed.data.code === "P2002";
}

/**
 * A request that failed validation names each failing field path and rule,
 * never the submitted values, so a producer's 400 explains itself.
 */
export function invalidRequestMessage(error: z.ZodError | SyntaxError): string {
  if (error instanceof SyntaxError) return "Invalid request: malformed JSON";
  const issues = error.issues
    .slice(0, 5)
    .map((issue) => `${issue.path.join(".") || "(body)"}: ${issue.code}`);
  return `Invalid request: ${issues.join("; ")}`;
}

function classifyCode(code: string): TransientDatabaseFailureReason | null {
  switch (code) {
    case "P2024":
      return "pool_timeout";
    case "P1017":
      return "connection_closed";
    case "P1001":
    case "P1002":
    case "P1008":
      return "database_unavailable";
    case "P2028":
      return "transaction_timeout";
    case "P2034":
      return "serialization_conflict";
    default:
      if (SOCKET_CLOSED_CODES.has(code)) return "connection_closed";
      if (
        PG_UNAVAILABLE_SQLSTATES.has(code) ||
        SOCKET_UNAVAILABLE_CODES.has(code)
      )
        return "database_unavailable";
      return null;
  }
}

function classifyDriverMessage(
  message: string,
): TransientDatabaseFailureReason | null {
  const normalized = message.toLowerCase();
  if (normalized.includes("timeout exceeded when trying to connect"))
    return "pool_timeout";
  if (
    normalized.includes("connection terminated unexpectedly") ||
    normalized.includes("connection terminated due to connection timeout")
  )
    return "connection_closed";
  return null;
}

const ErrorCodeObjectSchema = z.object({
  code: z.string(),
});

const ErrorCauseObjectSchema = z.object({
  cause: z.unknown(),
});

function classifyPrismaFailure(
  error: unknown,
): TransientDatabaseFailureReason | null {
  const parsed = PrismaFailureSchema.safeParse(error);
  if (!parsed.success) return null;
  const byPrismaCode = classifyCode(parsed.data.code);
  if (byPrismaCode !== null) return byPrismaCode;
  const meta = prismaMeta(parsed.data.meta);
  return typeof meta["originalCode"] === "string"
    ? classifyCode(meta["originalCode"])
    : null;
}

function classifySingleError(
  error: unknown,
): TransientDatabaseFailureReason | null {
  const byPrisma = classifyPrismaFailure(error);
  if (byPrisma !== null) return byPrisma;
  const coded = ErrorCodeObjectSchema.safeParse(error);
  if (coded.success) {
    const byCode = classifyCode(coded.data.code);
    if (byCode !== null) return byCode;
  }
  return error instanceof Error ? classifyDriverMessage(error.message) : null;
}

/**
 * Classifies transient database connectivity, pool-acquisition, and
 * transaction-contention failures into a bounded Prometheus reason label.
 * Walks wrapped error causes so driver-adapter and raw `pg`/`pg-pool`
 * failures are recognized alongside Prisma `P####` codes.
 */
export function transientDatabaseFailureReason(
  error: unknown,
): TransientDatabaseFailureReason | null {
  let current: unknown = error;
  for (let depth = 0; depth < 8; depth += 1) {
    if (current === null || current === undefined) return null;
    const reason = classifySingleError(current);
    if (reason !== null) return reason;
    const wrapped = ErrorCauseObjectSchema.safeParse(current);
    if (!wrapped.success) return null;
    current = wrapped.data.cause;
  }
  return null;
}

/** A database failure the same request may not meet again. */
export function isTransientDatabaseFailure(error: unknown) {
  return transientDatabaseFailureReason(error) !== null;
}

const MAX_VALUE_LENGTH = 120;

/**
 * Meta keys that name a schema object, never a value. Prisma's `meta` can also
 * hold the offending column values or the driver's message, so only these are
 * logged.
 */
const SCHEMA_KEYS = [
  "modelName",
  "target",
  "field_name",
  "column",
  "table",
  "constraint",
  "operation",
  "kind",
  "originalCode",
] as const;

/** Timings of an expired transaction (P2028): its limit and how long it ran. */
const NUMBER_KEYS = ["timeout", "timeTaken"] as const;

function schemaName(value: unknown): string | string[] | undefined {
  if (typeof value === "string")
    return value.slice(0, MAX_VALUE_LENGTH) || undefined;
  if (Array.isArray(value)) {
    const names = value.flatMap((entry): string[] =>
      typeof entry === "string" ? [entry.slice(0, MAX_VALUE_LENGTH)] : [],
    );
    return names.length === 0 ? undefined : names;
  }
  // A driver reports a constraint as `{ fields: [...] }` or `{ index: "..." }`.
  if (value !== null && typeof value === "object") {
    const record = z
      .object({
        fields: z.unknown().optional(),
        index: z.unknown().optional(),
      })
      .safeParse(value);
    if (record.success)
      return schemaName(record.data.fields) ?? schemaName(record.data.index);
  }
  return undefined;
}

type MetaValue = string | string[] | number;

function pickSchemaNames(source: unknown): Record<string, MetaValue> {
  const record = z.record(z.string(), z.unknown()).safeParse(source);
  if (!record.success) return {};
  const data = record.data;
  const entries: [string, MetaValue][] = [
    ...SCHEMA_KEYS.flatMap((key) => {
      const name = schemaName(data[key]);
      return name === undefined
        ? []
        : [[key, name] satisfies [string, MetaValue]];
    }),
    ...NUMBER_KEYS.flatMap((key) => {
      const value = data[key];
      return typeof value === "number" && Number.isFinite(value)
        ? [[key, value] satisfies [string, MetaValue]]
        : [];
    }),
  ];
  return Object.fromEntries(entries);
}

const AdapterCauseSchema = z.object({
  driverAdapterError: z.object({ cause: z.unknown() }).optional(),
});

/**
 * The schema objects a Prisma error names: its own `meta` and, under a driver
 * adapter, the driver's cause (kind, original SQLSTATE, table, column,
 * constraint). Never a column value, a query, or an error message.
 */
export function prismaMeta(meta: unknown): Record<string, MetaValue> {
  const adapter = AdapterCauseSchema.safeParse(meta);
  return {
    ...pickSchemaNames(meta),
    ...(adapter.success
      ? pickSchemaNames(adapter.data.driverAdapterError?.cause)
      : {}),
  };
}

/**
 * What the server logs for a request that failed unexpectedly. The error
 * type and, for a Prisma error, its code and the schema objects it names make
 * the failure diagnosable; the message, stack and request body stay out
 * because they can carry data and credentials.
 */
export function describeFailure(error: Error) {
  const prisma = PrismaFailureSchema.safeParse(error);
  // A system error's code (ECONNRESET, ENOMEM) names its cause without data.
  const errorCode =
    "code" in error && typeof error.code === "string" ? error.code : undefined;
  return {
    errorType: error.name,
    ...(prisma.success
      ? { code: prisma.data.code, meta: prismaMeta(prisma.data.meta) }
      : errorCode === undefined
        ? {}
        : { errorCode }),
  };
}

/**
 * The answer to a request that failed unexpectedly, after logging why: a
 * database that dropped, timed out or aborted the work is unavailable (503, so
 * the same request can be sent again) and logged as a structured warning with
 * its bounded reason; anything else is an internal failure.
 */
export function failedRequest(
  c: Context<{ Variables: { principal: Principal; requestId: string } }>,
  error: Error,
  options?: {
    readonly recordTransientDatabaseFailure?: (
      reason: TransientDatabaseFailureReason,
    ) => void;
  },
) {
  const transientReason = transientDatabaseFailureReason(error);
  if (transientReason !== null) {
    options?.recordTransientDatabaseFailure?.(transientReason);
    console.warn(
      JSON.stringify({
        message: "delivery_transient_database_failure",
        reason: transientReason,
        requestId: c.get("requestId"),
        method: c.req.method,
        route: routePath(c),
        ...describeFailure(error),
      }),
    );
    return c.json(
      {
        error: {
          code: "UNAVAILABLE",
          message: "Delivery's database was unavailable; retry the request",
          requestId: c.get("requestId"),
        },
      },
      503,
    );
  }
  console.error(
    JSON.stringify({
      message: "delivery_request_failed",
      requestId: c.get("requestId"),
      method: c.req.method,
      route: routePath(c),
      ...describeFailure(error),
    }),
  );
  return c.json(
    {
      error: {
        code: "INTERNAL",
        message: "Delivery request failed",
        requestId: c.get("requestId"),
      },
    },
    500,
  );
}
