import { prisma } from "#src/database/index.ts";
import { createUnscopedPrismaClient } from "#src/database/tenancy/client-factory.ts";

/**
 * Unscoped Prisma client with unrestricted access to tenant-owned models.
 *
 * Only legitimately global modules (polling, durable ingestion, lake
 * compaction, metrics, cleanup, and test harnesses) may import this client.
 * Feature code must use the tenant-safe `prisma` export from
 * `#src/database/index.ts`.
 *
 * Every runtime access forwards through the live `#src/database/index.ts`
 * `prisma` binding so there is a single active connection pool in production
 * and every existing `vi.mock("#src/database/index.ts", ...)` test intercepts
 * both `prisma` and `unscopedPrisma` automatically.
 */
const proxyTarget = createUnscopedPrismaClient(false);

export const unscopedPrisma = new Proxy(proxyTarget, {
  get(_target, prop): unknown {
    const value: unknown = Reflect.get(prisma, prop);
    if (typeof value === "function") {
      return (...args: unknown[]): unknown =>
        Reflect.apply(value, prisma, args);
    }
    return value;
  },
  has(_target, prop) {
    return Reflect.has(prisma, prop);
  },
  ownKeys() {
    return Reflect.ownKeys(prisma);
  },
  getOwnPropertyDescriptor(_target, prop) {
    return Reflect.getOwnPropertyDescriptor(prisma, prop);
  },
});

export type UnscopedPrismaClient = typeof unscopedPrisma;

type UnscopedTxCallback = Extract<
  Parameters<UnscopedPrismaClient["$transaction"]>[0],
  (arg: never) => unknown
>;
export type UnscopedDb = Parameters<UnscopedTxCallback>[0];
