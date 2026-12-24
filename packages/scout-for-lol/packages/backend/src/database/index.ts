import { z } from "zod";
import { createUnscopedPrismaClient } from "#src/database/tenancy/client-factory.ts";
import {
  asTenantSafeClient,
  type TenantSafePrismaClient,
} from "#src/database/tenancy/prisma.ts";

const TransientDatabaseErrorCodeSchema = z.object({
  code: z.enum([
    "EAI_AGAIN",
    "ENOTFOUND",
    "ECONNREFUSED",
    "ECONNRESET",
    "ETIMEDOUT",
    "P1001",
    "P1002",
    "P2024",
  ]),
});

const ErrorWithCauseSchema = z.object({
  cause: z.unknown(),
});

/**
 * Identifies transient PostgreSQL / DNS connectivity failures that Temporal
 * activity retries should absorb without paging error tracking on the first
 * attempt.
 */
export function isTransientDatabaseError(error: unknown, depth = 0): boolean {
  if (error === null || error === undefined || depth > 3) {
    return false;
  }
  if (TransientDatabaseErrorCodeSchema.safeParse(error).success) {
    return true;
  }
  const withCause = ErrorWithCauseSchema.safeParse(error);
  return (
    withCause.success &&
    withCause.data.cause !== undefined &&
    isTransientDatabaseError(withCause.data.cause, depth + 1)
  );
}

/**
 * Default tenant-safe Prisma client.
 *
 * Queries on core tenant-owned models (`player`, `account`, `subscription`,
 * `competition`, `dare`, `duelSeries`, `confirmationIntent`, `report`) require
 * an explicit `serverId` / `guildId` filter at compile time. Legitimately
 * global operations import `unscopedPrisma` from
 * `#src/database/tenancy/unscoped.ts`.
 */
export const prisma: TenantSafePrismaClient = asTenantSafeClient(
  createUnscopedPrismaClient(true),
);

export type ExtendedPrismaClient = typeof prisma;

/**
 * The transaction client that the tenant-safe Prisma client supplies to
 * `$transaction` callbacks.
 */
type TxCallback = Extract<
  Parameters<ExtendedPrismaClient["$transaction"]>[0],
  (arg: never) => unknown
>;
export type Db = Parameters<TxCallback>[0];
