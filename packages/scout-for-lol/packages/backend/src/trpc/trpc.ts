/**
 * tRPC initialization
 *
 * Sets up the core tRPC instance with context and middleware.
 */

import { initTRPC, TRPCError } from "@trpc/server";
import { PermissionDeniedCauseSchema } from "@scout-for-lol/data";
import type { z } from "zod";
import {
  AccessRefusalCauseSchema,
  type AccessRefusal,
} from "#src/trpc/access-refusal.ts";
import type { Context } from "#src/trpc/context.ts";
import {
  DiscordLinkRequiredCauseSchema,
  requireDiscordUser,
} from "#src/trpc/discord-link.ts";
import configuration from "#src/configuration.ts";
import { findReportLakeRebuildingError } from "#src/report-lake/recovery/lake-recovery.ts";
import { trpcCallDuration, trpcCallsTotal } from "#src/metrics/platform/web.ts";

/**
 * Find the machine-readable reason a FORBIDDEN carries. The gates throw it as
 * the error `cause`, but tRPC re-wraps middleware errors, so the payload can
 * sit a few links down the cause chain — walk it rather than reading
 * `error.cause` directly.
 */
function findCause<T>(
  schema: z.ZodType<T>,
  error: unknown,
  depth = 0,
): T | null {
  if (error === null || typeof error !== "object" || depth > 6) return null;
  const parsed = schema.safeParse(error);
  if (parsed.success) return parsed.data;
  return "cause" in error ? findCause(schema, error.cause, depth + 1) : null;
}

/** Why an ordinary person was turned away, when that is what `error` says. */
export function accessRefusalOf(error: unknown): AccessRefusal | null {
  return findCause(AccessRefusalCauseSchema, error)?.accessRefusal ?? null;
}

const t = initTRPC.context<Context>().create({
  errorFormatter({ shape, error }) {
    return {
      ...shape,
      data: {
        ...shape.data,
        // Include Zod validation errors in response
        zodError: error.cause instanceof Error ? error.cause.message : null,
        // A FORBIDDEN from the guild-permission gate carries the missing
        // `{ resource, action }` so the SPA can name the exact scope.
        missingPermission:
          findCause(PermissionDeniedCauseSchema, error)?.missingPermission ??
          null,
        accessRefusal: accessRefusalOf(error),
        // True when the account has no Discord and the procedure needs one, so
        // the SPA can offer to link it.
        discordLinkRequired:
          findCause(DiscordLinkRequiredCauseSchema, error) !== null,
      },
    };
  },
});

/**
 * Export reusable router and procedure helpers
 */
export const router = t.router;
export const middleware = t.middleware;

/**
 * Records latency and outcome for every procedure call.
 *
 * Deliberately a middleware rather than the adapter's `onError` hook: `onError`
 * only fires on failure, so it can produce an error count but never an error
 * *rate*. `next()` reports `{ ok }` without throwing, so success and failure
 * are both observed here.
 *
 * `path` is the procedure name from the router definition — a bounded set — so
 * it is safe as a label.
 */
const withTrpcMetrics = t.middleware(async ({ path, type, next }) => {
  const start = performance.now();
  const rawResult = await next();
  const privateSupport =
    path.startsWith("feedback.") || path.startsWith("operations.inbox.");
  // A driver failure can embed query parameters. Support contents never belong
  // in the HTTP error, logs, or Bugsink; preserve the failure code, not its payload.
  const result =
    privateSupport &&
    !rawResult.ok &&
    rawResult.error.code === "INTERNAL_SERVER_ERROR"
      ? {
          ...rawResult,
          error: new TRPCError({
            code: "INTERNAL_SERVER_ERROR",
            message: "Scout support is temporarily unavailable. Please retry.",
          }),
        }
      : rawResult;
  const procedure = path === "" ? "unknown" : path;
  trpcCallDuration.observe({ procedure }, (performance.now() - start) / 1000);
  trpcCallsTotal.inc({
    procedure,
    type,
    code: result.ok ? "OK" : result.error.code,
  });
  return result;
});

/** Any procedure that needs the report lake while its first build is made. */
const withReportLakeRebuilding = t.middleware(async ({ next }) => {
  const result = await next();
  if (result.ok) return result;
  const rebuilding = findReportLakeRebuildingError(result.error);
  if (rebuilding === undefined) return result;
  return {
    ...result,
    error: new TRPCError({
      code: "SERVICE_UNAVAILABLE",
      message: rebuilding.message,
      cause: rebuilding,
    }),
  };
});

/**
 * Base procedure every exported procedure builds on, so instrumentation is
 * automatic and no router has to opt in (or can forget to).
 */
const instrumentedProcedure = t.procedure
  .use(withTrpcMetrics)
  .use(withReportLakeRebuilding);

export const publicProcedure = instrumentedProcedure;

/**
 * Middleware that enforces user authentication via session
 */
const isAuthenticated = middleware(async ({ ctx, next }) => {
  if (!ctx.user) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "You must be logged in to access this resource",
    });
  }
  return next({
    ctx: {
      ...ctx,
      user: ctx.user,
    },
  });
});

/**
 * Protected procedure - requires session-based authentication
 */
export const protectedProcedure = instrumentedProcedure.use(isAuthenticated);

/**
 * Web read middleware - requires a valid scout_session cookie.
 * Use webProcedure for queries that only read state.
 */
const hasWebSession = middleware(async ({ ctx, next }) => {
  if (ctx.webSession === null || ctx.user === null) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Web session required — sign in at /app/login",
    });
  }
  return next({
    ctx: {
      ...ctx,
      webSession: ctx.webSession,
      user: ctx.user,
    },
  });
});

/**
 * Web mutation middleware - requires a valid scout_session cookie AND
 * a matching CSRF token in both the cookie and X-CSRF-Token header,
 * AND a same-origin Origin header. Use webMutationProcedure for any
 * state-changing endpoint.
 */
export function assertWebCsrf(
  webSession: NonNullable<Context["webSession"]>,
): void {
  const { csrfToken, csrfHeader, origin } = webSession;

  if (
    csrfToken === null ||
    csrfHeader === null ||
    csrfToken !== csrfHeader ||
    csrfToken.length === 0 ||
    csrfHeader.length === 0
  ) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "CSRF token missing or mismatched",
    });
  }

  const expectedOrigin = configuration.webAppOrigin;
  if (expectedOrigin !== undefined && origin !== expectedOrigin) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Cross-origin request rejected",
    });
  }
}

export function requireWebMutationSession(ctx: Context) {
  if (ctx.webSession === null || ctx.user === null) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Web session required — sign in at /app/login",
    });
  }

  assertWebCsrf(ctx.webSession);

  return { ...ctx, webSession: ctx.webSession, user: ctx.user };
}

const hasWebSessionWithCsrf = middleware(async ({ ctx, next }) => {
  return next({ ctx: requireWebMutationSession(ctx) });
});

export const webProcedure = instrumentedProcedure.use(hasWebSession);
export const webMutationProcedure = instrumentedProcedure.use(
  hasWebSessionWithCsrf,
);

/**
 * Procedures about Discord itself: guild lists, permissions, and anything a
 * server records against a Discord person. `ctx.user.discordId` is guaranteed;
 * an account without Discord gets `error.data.discordLinkRequired`.
 *
 * Procedures about what a person owns in Scout use {@link webProcedure} and
 * `ctx.user.id`.
 */
const hasDiscord = middleware(async ({ ctx, next }) => {
  if (ctx.user === null) {
    throw new TRPCError({
      code: "UNAUTHORIZED",
      message: "Web session required — sign in at /app/login",
    });
  }
  return next({ ctx: { user: requireDiscordUser(ctx.user) } });
});

export const discordProcedure = webProcedure.use(hasDiscord);
export const discordMutationProcedure = webMutationProcedure.use(hasDiscord);
