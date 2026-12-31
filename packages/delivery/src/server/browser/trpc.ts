import {
  TRPCError,
  type AnyTRPCRouter,
  type TRPC_ERROR_CODE_KEY,
} from "@trpc/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  createConsoleTRPC,
  type ConsoleIdentity,
  type ConsoleTRPCContext,
} from "@shepherdjerred/console-server";
import { DeliveryError } from "#domain/error.ts";
import { authenticate, requireScope } from "#infrastructure/auth.ts";
import type { RuntimeConfig } from "#infrastructure/config.ts";
import type { Principal } from "#shared/contract.ts";
import {
  describeFailure,
  invalidRequestMessage,
  isTransientDatabaseFailure,
  isUniqueViolation,
  transientDatabaseFailureReason,
  type TransientDatabaseFailureReason,
} from "#server/request-failure.ts";
import type {
  TrpcProcedureResult,
  TrpcProcedureType,
} from "#server/request-counts.ts";

export type DeliveryTRPCContext = ConsoleTRPCContext & {
  readonly principal: Principal;
  /**
   * Refuses `PAUSED` while Delivery's writes are paused, unless the write's
   * REST twin at `restPath` may run then (or an optional settlement predicate
   * holds): one rule decides for both.
   */
  readonly writable: (
    restPath: string,
    allow?: () => Promise<boolean>,
  ) => Promise<void>;
  /** Records a bounded per-procedure tRPC metric sample when configured. */
  readonly recordProcedure?: (
    procedure: string,
    type: TrpcProcedureType,
    result: TrpcProcedureResult,
  ) => void;
};

/** The HTTP status of each Delivery refusal, as its tRPC code. */
const TRPC_CODES = {
  NOT_FOUND: "NOT_FOUND",
  UNAUTHORIZED: "UNAUTHORIZED",
  FORBIDDEN: "FORBIDDEN",
  PAUSED: "SERVICE_UNAVAILABLE",
  UNAVAILABLE: "SERVICE_UNAVAILABLE",
  CONFLICT: "CONFLICT",
  SOURCE_SUPERSEDED: "CONFLICT",
  POLICY_MISMATCH: "CONFLICT",
  BUSY: "CONFLICT",
  INVALID: "BAD_REQUEST",
} as const satisfies Record<DeliveryError["code"], TRPC_ERROR_CODE_KEY>;

/** A refusal or failure, already in the words and code REST answers with. */
class DeliveryTRPCError extends TRPCError {
  constructor(
    readonly deliveryCode: DeliveryError["code"] | "INTERNAL",
    code: TRPC_ERROR_CODE_KEY,
    message: string,
    cause: unknown,
  ) {
    super({ code, message, cause });
  }
}

/**
 * The REST error mapping (`app.ts` `onError`) for a procedure's failure:
 * Delivery's own refusals keep their code and message, invalid input is
 * `INVALID` naming the failing fields, a duplicate is a conflict, a database
 * that dropped is retryable, and anything else is an internal failure whose
 * message never reaches the caller.
 */
function deliveryFailure(cause: unknown): DeliveryTRPCError | null {
  if (cause instanceof DeliveryTRPCError) return null;
  if (cause instanceof DeliveryError)
    return new DeliveryTRPCError(
      cause.code,
      TRPC_CODES[cause.code],
      cause.message,
      cause,
    );
  if (cause instanceof z.ZodError || cause instanceof SyntaxError)
    return new DeliveryTRPCError(
      "INVALID",
      "BAD_REQUEST",
      invalidRequestMessage(cause),
      cause,
    );
  if (isUniqueViolation(cause))
    return new DeliveryTRPCError(
      "CONFLICT",
      "CONFLICT",
      "The request conflicts with an existing record",
      cause,
    );
  if (isTransientDatabaseFailure(cause))
    return new DeliveryTRPCError(
      "UNAVAILABLE",
      "SERVICE_UNAVAILABLE",
      "Delivery's database was unavailable; retry the request",
      cause,
    );
  return null;
}

const { publicProcedure, router } = createConsoleTRPC<
  DeliveryTRPCContext,
  { deliveryCode: string | null }
>({
  errorData: (error) => ({
    deliveryCode:
      error instanceof DeliveryTRPCError
        ? error.deliveryCode
        : error.code === "BAD_REQUEST"
          ? "INVALID"
          : null,
  }),
});

export { router };

/** Every Delivery procedure: its failures read as REST's do, and its invocations are traced and metered. */
export const deliveryProcedure = publicProcedure.use(
  async ({ ctx, path, type, next }) => {
    const result = await next();
    ctx.recordProcedure?.(path, type, result.ok ? "ok" : "error");
    if (result.ok) return result;
    const mapped = deliveryFailure(result.error.cause);
    if (mapped !== null) throw mapped;
    if (result.error.code !== "INTERNAL_SERVER_ERROR") return result;
    throw new DeliveryTRPCError(
      "INTERNAL",
      "INTERNAL_SERVER_ERROR",
      "Delivery request failed",
      result.error.cause ?? result.error,
    );
  },
);

/** A read: the caller holds `read`, as every REST `GET` requires. */
export const readProcedure = deliveryProcedure.use(({ ctx, next }) => {
  requireScope(ctx.principal, "read");
  return next();
});

/** A write; its resolver first asks `ctx.writable` with its REST twin's path. */
export const writeProcedure = deliveryProcedure;

function consoleIdentity(principal: Principal): ConsoleIdentity {
  return principal.kind === "human"
    ? { kind: "viewer", login: principal.id, displayName: null }
    : { kind: "machine", id: principal.id, scopes: principal.scopes };
}

type AppEnv = { Variables: { principal: Principal; requestId: string } };

/**
 * Serves `router` at `/trpc` beside the REST API: the same authentication,
 * the same pause rule for writes, and a log line for an internal failure that
 * names the procedure, never the input.
 */
export function mountDeliveryTRPC<E extends AppEnv>(
  app: Hono<E>,
  options: {
    router: AnyTRPCRouter;
    config: RuntimeConfig;
    peerAddress: (request: Request) => string | null;
    reportError?: (error: Error) => void;
    /** Throws `PAUSED` unless a write to `restPath` (or `allow`) may run now. */
    writable: (
      restPath: string,
      allow?: () => Promise<boolean>,
    ) => Promise<void>;
    recordProcedure?: (
      procedure: string,
      type: TrpcProcedureType,
      result: TrpcProcedureResult,
    ) => void;
    recordTransientDatabaseFailure?: (
      reason: TransientDatabaseFailureReason,
    ) => void;
  },
) {
  const handle = (c: Context<{ Variables: { requestId: string } }>) =>
    fetchRequestHandler({
      endpoint: "/trpc",
      req: c.req.raw,
      router: options.router,
      createContext: async (): Promise<DeliveryTRPCContext> => {
        let principal: Principal;
        try {
          principal = await authenticate(
            c.req.raw,
            options.peerAddress(c.req.raw),
            options.config,
          );
        } catch (error) {
          throw deliveryFailure(error) ?? error;
        }
        return {
          identity: consoleIdentity(principal),
          requestId: c.get("requestId"),
          principal,
          writable: options.writable,
          ...(options.recordProcedure === undefined
            ? {}
            : { recordProcedure: options.recordProcedure }),
        };
      },
      // As REST's `failedRequest`: transient database blips warn + meter
      // without Sentry noise; unexpected internal failures report to Sentry.
      onError: ({ error, path }) => {
        const cause = error.cause ?? error;
        const transientReason = transientDatabaseFailureReason(cause);
        if (transientReason !== null) {
          options.recordTransientDatabaseFailure?.(transientReason);
          console.warn(
            JSON.stringify({
              message: "delivery_transient_database_failure",
              reason: transientReason,
              requestId: c.get("requestId"),
              method: c.req.method,
              route: `/trpc/${path ?? "unknown"}`,
              ...(cause instanceof Error ? describeFailure(cause) : {}),
            }),
          );
          return;
        }
        if (error.code !== "INTERNAL_SERVER_ERROR") return;
        options.reportError?.(cause);
        console.error(
          JSON.stringify({
            message: "delivery_request_failed",
            requestId: c.get("requestId"),
            method: c.req.method,
            route: `/trpc/${path ?? "unknown"}`,
            ...(cause instanceof Error ? describeFailure(cause) : {}),
          }),
        );
      },
    });
  app.all("/trpc", handle);
  app.all("/trpc/*", handle);
}
