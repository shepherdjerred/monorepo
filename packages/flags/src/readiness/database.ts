import { z } from "zod";
import { Prisma } from "#generated/prisma/client.ts";
import { createFlagsPrismaClient } from "./postgres-pool.ts";

/**
 * Whether this process can serve what consumers need. Every snapshot and
 * evaluation starts with a revision read, so a pod that cannot reach
 * PostgreSQL answers each of them with an error.
 */
export type FlagsReadiness = {
  /** False when the database does not answer within the timeout. */
  readonly ready: () => Promise<boolean>;
  readonly close: () => Promise<void>;
};

/**
 * Below the kubelet's 1 s probe timeout, so `/readyz` answers 503 itself. The
 * pod leaves the Service after three failures in a row, 10 s apart
 * (`httpProbes` in homelab), so one slow answer changes nothing.
 */
export const FLAGS_READINESS_TIMEOUT_MS = 750;

/** Why a check failed, safe to log: names and codes, never a message. */
type CheckFailure = {
  readonly errorType: string;
  /** Prisma's or the system's code, such as `P2010` or `EAI_AGAIN`. */
  readonly code?: string | undefined;
  /** The driver's class, such as `AuthenticationFailed`. */
  readonly kind?: string | undefined;
  /** PostgreSQL's SQLSTATE, such as `53300`. */
  readonly sqlState?: string | undefined;
};

const TIMED_OUT: CheckFailure = { errorType: "timeout" };

const CodeSchema = z.object({ code: z.string() });
const DriverCauseSchema = z.object({
  meta: z.object({
    driverAdapterError: z.object({
      cause: z.object({
        kind: z.string(),
        originalCode: z.string().optional(),
      }),
    }),
  }),
});

/** Messages stay out: they can name hosts, users and connection strings. */
export function describeCheckFailure(error: unknown): CheckFailure {
  const cause =
    DriverCauseSchema.safeParse(error).data?.meta.driverAdapterError.cause;
  return {
    errorType: error instanceof Error ? error.name : "unknown",
    code: CodeSchema.safeParse(error).data?.code,
    kind: cause?.kind,
    sqlState: cause?.originalCode,
  };
}

/**
 * Bounds `check` and runs one at a time: requests that arrive while a check
 * is running share it, including one that has already outlived the timeout.
 */
export function createFlagsReadiness({
  check,
  close = () => Promise.resolve(),
  timeoutMs = FLAGS_READINESS_TIMEOUT_MS,
}: {
  /** Rejects when the database is unavailable; must settle on its own. */
  readonly check: () => Promise<unknown>;
  readonly close?: () => Promise<void>;
  readonly timeoutMs?: number;
}): FlagsReadiness {
  /** Settles with why the check failed, or undefined when it passed. */
  let running: Promise<CheckFailure | undefined> | undefined;
  let lastReady = true;

  async function outcome(): Promise<CheckFailure | undefined> {
    try {
      await check();
      return undefined;
    } catch (error) {
      return describeCheckFailure(error);
    }
  }

  async function run(): Promise<CheckFailure | undefined> {
    const failure = await outcome();
    running = undefined;
    return failure;
  }

  return {
    ready: async () => {
      running ??= run();
      const timeout = Promise.withResolvers<CheckFailure>();
      const timer = setTimeout(() => {
        timeout.resolve(TIMED_OUT);
      }, timeoutMs);
      const failure = await Promise.race([running, timeout.promise]);
      clearTimeout(timer);
      const ready = failure === undefined;
      if (ready !== lastReady) {
        lastReady = ready;
        console.warn(
          JSON.stringify({
            message: ready
              ? "flags_database_reachable"
              : "flags_database_unreachable",
            service: "flags",
            ...failure,
          }),
        );
      }
      return ready;
    },
    close,
  };
}

/**
 * The check against PostgreSQL, on one connection of its own. Probes then
 * never take a connection from evaluations, and a busy pool does not read as
 * an unreachable database. The client-side limits close a connection that
 * stops answering, so the next probe opens a new one instead of waiting on a
 * dead socket.
 */
export function createPostgresReadiness(databaseUrl: string): FlagsReadiness {
  const prisma = createFlagsPrismaClient(databaseUrl, {
    application_name: "flags-readiness",
    max: 1,
    connectionTimeoutMillis: FLAGS_READINESS_TIMEOUT_MS,
    query_timeout: FLAGS_READINESS_TIMEOUT_MS,
  });
  return createFlagsReadiness({
    check: () => prisma.$queryRaw(Prisma.sql`SELECT 1`),
    close: () => prisma.$disconnect(),
  });
}
