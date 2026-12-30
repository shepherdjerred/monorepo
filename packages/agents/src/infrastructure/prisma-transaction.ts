import { PrismaPg } from "@prisma/adapter-pg";
import { Prisma, PrismaClient } from "#generated/prisma/client.ts";
import { TRANSACTION_OPTIONS } from "#infrastructure/prisma-mapping.ts";

export const DEFAULT_WRITE_CONFLICT_MAX_RETRIES = 4;
export const DEFAULT_WRITE_CONFLICT_BASE_DELAY_MS = 25;
export const DEFAULT_WRITE_CONFLICT_MAX_DELAY_MS = 250;

export type RetryWriteConflictOptions = {
  readonly maxRetries?: number;
  readonly baseDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly random?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
};

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * Transient PostgreSQL SQLSTATEs that roll back a transaction safely and can
 * succeed on replay:
 * - `25006`: `read_only_sql_transaction` (CNPG primary switchover / failover)
 * - `40001`: `serialization_failure`
 * - `40P01`: `deadlock_detected`
 */
const RETRYABLE_POSTGRES_SQLSTATES = new Set(["25006", "40001", "40P01"]);
const READ_ONLY_TRANSACTION_MESSAGE =
  /cannot execute .+ in a read-only transaction/iu;
const MAX_CAUSE_DEPTH = 8;

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;
}

function hasRetryableSqlState(candidate: unknown): boolean {
  for (const key of ["originalCode", "code"] as const) {
    const value = field(candidate, key);
    if (typeof value === "string" && RETRYABLE_POSTGRES_SQLSTATES.has(value)) {
      return true;
    }
  }
  return false;
}

function hasRetryablePrismaMeta(error: unknown): boolean {
  const meta = field(error, "meta");
  if (hasRetryableSqlState(meta)) return true;
  const adapterCause = field(field(meta, "driverAdapterError"), "cause");
  return hasRetryableSqlState(adapterCause);
}

/**
 * Whether a transaction failure is a transient write conflict, deadlock, or
 * failover read-only transaction that can be safely replayed.
 */
export function isRetryableTransactionError(error: unknown): boolean {
  if (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2034"
  ) {
    return true;
  }
  const visited = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (current === null || current === undefined || visited.has(current)) {
      return false;
    }
    visited.add(current);
    if (hasRetryablePrismaMeta(current) || hasRetryableSqlState(current)) {
      return true;
    }
    if (
      current instanceof Error &&
      READ_ONLY_TRANSACTION_MESSAGE.test(current.message)
    ) {
      return true;
    }
    current = field(current, "cause");
  }
  return false;
}

export function computeWriteConflictBackoffMs(
  retryAttempt: number,
  options?: Pick<
    RetryWriteConflictOptions,
    "baseDelayMs" | "maxDelayMs" | "random"
  >,
): number {
  const baseDelayMs = Math.max(
    0,
    options?.baseDelayMs ?? DEFAULT_WRITE_CONFLICT_BASE_DELAY_MS,
  );
  const maxDelayMs = Math.max(
    0,
    options?.maxDelayMs ?? DEFAULT_WRITE_CONFLICT_MAX_DELAY_MS,
  );
  if (maxDelayMs === 0) return 0;
  const ceiling = Math.min(maxDelayMs, baseDelayMs * 2 ** retryAttempt);
  const floor = Math.min(
    ceiling,
    Math.max(baseDelayMs, Math.floor(ceiling / 2)),
  );
  const random = options?.random ?? Math.random;
  const sample = Math.min(1, Math.max(0, random()));
  return Math.min(ceiling, floor + Math.floor(sample * (ceiling - floor + 1)));
}

export async function retryAgentWriteConflict<T>(
  prisma: PrismaClient,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: RetryWriteConflictOptions,
): Promise<T> {
  const maxRetries = Math.max(
    0,
    Math.floor(options?.maxRetries ?? DEFAULT_WRITE_CONFLICT_MAX_RETRIES),
  );
  const sleep = options?.sleep ?? defaultSleep;

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await prisma.$transaction(write, TRANSACTION_OPTIONS);
    } catch (error) {
      // A P2034 write conflict/deadlock or failover 25006 read-only
      // transaction leaves no partial writes committed. Replay the whole
      // database operation, including any reads used to compute its writes,
      // with short jittered exponential backoff.
      if (!isRetryableTransactionError(error) || attempt >= maxRetries) {
        throw error;
      }
      const delayMs = computeWriteConflictBackoffMs(attempt + 1, options);
      if (delayMs > 0) {
        await sleep(delayMs);
      }
    }
  }
}

export function createAgentsDatabase(connectionString: string): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}
