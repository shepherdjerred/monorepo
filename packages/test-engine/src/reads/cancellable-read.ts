import { Prisma, type PrismaClient } from "#generated/prisma/client.ts";
import { z } from "zod";

const BackendRowSchema = z.tuple([z.object({ pid: z.number().int() })]);

async function cancelBackend(prisma: PrismaClient, pid: number): Promise<void> {
  try {
    await prisma.$queryRaw(Prisma.sql`SELECT pg_cancel_backend(${pid}::int)`);
  } catch (error) {
    console.warn(
      JSON.stringify({
        message: "test_engine_query_cancel_failed",
        errorType: error instanceof Error ? error.name : typeof error,
      }),
    );
  }
}

/**
 * Runs read-only SQL that PostgreSQL stops as soon as `signal` aborts.
 *
 * Prisma cannot cancel a query, so dropping the promise would leave a
 * multi-second scan using the database's only CPU. The transaction pins one
 * connection, and an abort asks PostgreSQL to cancel whatever that connection
 * is running. The connection returns to the pool only after the cancel request
 * has been answered, so it can never reach a later query.
 */
export async function cancellableRead<T>(
  prisma: PrismaClient,
  signal: AbortSignal,
  read: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  return prisma.$transaction(async (tx) => {
    const [{ pid }] = BackendRowSchema.parse(
      await tx.$queryRaw(Prisma.sql`SELECT pg_backend_pid() AS pid`),
    );
    let cancelled: Promise<void> | undefined;
    const cancel = () => {
      cancelled = cancelBackend(prisma, pid);
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      signal.throwIfAborted();
      return await read(tx);
    } finally {
      signal.removeEventListener("abort", cancel);
      await cancelled;
    }
  });
}

/** Whether PostgreSQL or Prisma ended the query because it ran too long. */
export function isDatabaseTimeout(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    (error.code === "P2028" || error.message.includes("57014"))
  );
}
