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

function isWriteConflictError(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === "P2034"
  );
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
      // A P2034 rolls back every write in the transaction. Replay the whole
      // database operation, including any reads used to compute its writes,
      // with short jittered exponential backoff.
      if (!isWriteConflictError(error) || attempt >= maxRetries) {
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
