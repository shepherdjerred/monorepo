import { SpanKind, trace } from "@opentelemetry/api";
import {
  initTRPC,
  TRPCError,
  type AnyTRPCRouter,
  type inferRouterContext,
} from "@trpc/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  identityOf,
  requestIdOf,
  type ConsoleEnv,
  type ConsoleVariables,
} from "./context.ts";
import type { ReportError } from "./error-reporting.ts";
import {
  IdentityRejectedError,
  type ConsoleIdentity,
  type ConsoleMachine,
  type ConsoleViewer,
} from "./identity.ts";
import { recordSpanFailure } from "./request-span.ts";

/** What every console's tRPC context starts with. */
export type ConsoleTRPCContext = {
  readonly identity: ConsoleIdentity;
  readonly requestId: string;
};

/** What the server hands an app's `createContext`. */
export type ConsoleContextInput<
  TExtraVariables extends Record<string, unknown> = ConsoleVariables,
> = ConsoleTRPCContext & {
  readonly request: Request;
  readonly c: Context<ConsoleEnv<TExtraVariables>>;
};

const REJECTION_CODES = {
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  503: "SERVICE_UNAVAILABLE",
} as const;

export type ConsoleTRPCRootOptions<TErrorData extends object> = {
  /**
   * Fields an app adds to every error's `data`, such as its own error code
   * where tRPC's codes are coarser than the app's.
   */
  readonly errorData?: (error: TRPCError) => TErrorData;
};

/**
 * Builds a console's tRPC root: no transformer (plain JSON, as Hub and Tracker
 * use), Zod issues surfaced under `data.zodError`, SSE subscriptions with a
 * keep-alive ping, and the three procedure kinds every console needs.
 */
export function createConsoleTRPC<
  TContext extends ConsoleTRPCContext,
  TErrorData extends object = object,
>(options: ConsoleTRPCRootOptions<TErrorData> = {}) {
  const t = initTRPC.context<TContext>().create({
    errorFormatter: ({ shape, error }) => ({
      ...shape,
      data: {
        ...shape.data,
        ...options.errorData?.(error),
        zodError:
          error.cause instanceof z.ZodError
            ? z.flattenError(error.cause)
            : null,
      },
    }),
    sse: {
      // Tailscale serve and Bun's 60s idle timeout both close a quiet stream.
      ping: { enabled: true, intervalMs: 15_000 },
      client: { reconnectAfterInactivityMs: 30_000 },
    },
  });

  const trpcTracer = trace.getTracer("trpc");
  const publicProcedure = t.procedure.use(async ({ path, type, next }) => {
    if (type === "subscription") {
      return next();
    }
    return trpcTracer.startActiveSpan(
      `trpc.${path}`,
      {
        kind: SpanKind.INTERNAL,
        attributes: {
          "rpc.system": "trpc",
          "rpc.method": path,
          "trpc.type": type,
        },
      },
      async (span) => {
        try {
          const result = await next();
          if (!result.ok) {
            // A refusal (4xx) is an answer, not a failure of this service.
            if (getHTTPStatusCodeFromError(result.error) >= 500)
              recordSpanFailure(span, result.error);
            else span.setAttribute("trpc.error_code", result.error.code);
          }
          return result;
        } catch (error) {
          recordSpanFailure(span, error);
          throw error;
        } finally {
          span.end();
        }
      },
    );
  });

  /** A tailnet person, named by the trusted Tailscale proxy. */
  const viewerProcedure = publicProcedure.use(async ({ ctx, next }) => {
    if (ctx.identity.kind !== "viewer") {
      throw new TRPCError({
        code: "UNAUTHORIZED",
        message: "Tailscale identity required",
      });
    }
    const viewer: ConsoleViewer = ctx.identity;
    return next({ ctx: { viewer } });
  });

  /** A first-party caller whose token carries `scope`. */
  const machineProcedure = (scope: string) =>
    publicProcedure.use(async ({ ctx, next }) => {
      if (ctx.identity.kind !== "machine") {
        throw new TRPCError({
          code: "UNAUTHORIZED",
          message: "Machine credential required",
        });
      }
      if (!ctx.identity.scopes.includes(scope)) {
        throw new TRPCError({
          code: "FORBIDDEN",
          message: `Credential lacks ${scope} permission`,
        });
      }
      const machine: ConsoleMachine = ctx.identity;
      return next({ ctx: { machine } });
    });

  return {
    t,
    router: t.router,
    middleware: t.middleware,
    publicProcedure,
    viewerProcedure,
    machineProcedure,
  };
}

export type ConsoleTRPCOptions<
  TRouter extends AnyTRPCRouter,
  TExtraVariables extends Record<string, unknown> = ConsoleVariables,
> = {
  readonly router: TRouter;
  /** Adds the app's dependencies to the identity and request id. */
  readonly createContext: (
    input: ConsoleContextInput<TExtraVariables>,
  ) => inferRouterContext<TRouter> | Promise<inferRouterContext<TRouter>>;
  /** @default "/trpc" */
  readonly endpoint?: string;
  /**
   * Refuses a request body larger than this many bytes with `413`, counting
   * the streamed bytes, so a chunked body without a `content-length` is
   * bounded too. Unbounded when omitted.
   */
  readonly maxBodyBytes?: number;
};

export type MountTRPCOptions<
  TRouter extends AnyTRPCRouter,
  TExtraVariables extends Record<string, unknown> = ConsoleVariables,
> = ConsoleTRPCOptions<TRouter, TExtraVariables> & {
  readonly service: string;
  /** Ends live subscriptions when the server stops. */
  readonly shutdown: AbortSignal;
  readonly onError: ReportError;
};

/**
 * tRPC wraps a thrown error as `INTERNAL_SERVER_ERROR`; the error itself is
 * what failed. Any other code was chosen by the app, with its own message.
 */
export function reportableTRPCError(error: TRPCError): Error {
  return error.code === "INTERNAL_SERVER_ERROR" && error.cause !== undefined
    ? error.cause
    : error;
}

async function contextIdentity<
  TExtraVariables extends Record<string, unknown> = ConsoleVariables,
>(c: Context<ConsoleEnv<TExtraVariables>>): Promise<ConsoleIdentity> {
  try {
    return await identityOf(c);
  } catch (error) {
    if (error instanceof IdentityRejectedError) {
      throw new TRPCError({
        code: REJECTION_CODES[error.status],
        message: error.message,
        cause: error,
      });
    }
    throw error;
  }
}

/** Mounts tRPC's fetch adapter at `endpoint` and `endpoint/*`. */
export function mountTRPC<
  TRouter extends AnyTRPCRouter,
  TExtraVariables extends Record<string, unknown> = ConsoleVariables,
>(
  app: Hono<ConsoleEnv<TExtraVariables>>,
  options: MountTRPCOptions<TRouter, TExtraVariables>,
): void {
  const endpoint = options.endpoint ?? "/trpc";
  const handle = async (c: Context<ConsoleEnv<TExtraVariables>>) => {
    // A subscription is a long-lived request; tie it to shutdown so the
    // server can drain.
    const request = new Request(c.req.raw, {
      signal: AbortSignal.any([c.req.raw.signal, options.shutdown]),
    });
    return fetchRequestHandler({
      endpoint,
      req: request,
      router: options.router,
      createContext: async () => {
        const identity = await contextIdentity(c);
        return options.createContext({
          identity,
          requestId: requestIdOf(c),
          request,
          c,
        });
      },
      onError: ({ error, path, type }) => {
        const failed = getHTTPStatusCodeFromError(error) >= 500;
        // The identity middleware has already reported these.
        const reported =
          error.cause instanceof IdentityRejectedError && error.cause.reported;
        console.warn(
          JSON.stringify({
            level: failed ? "error" : "warn",
            message: "trpc_error",
            service: options.service,
            requestId: requestIdOf(c),
            path,
            type,
            code: error.code,
            error: error.message,
          }),
        );
        if (failed && !reported) {
          options.onError(reportableTRPCError(error), {
            requestId: requestIdOf(c),
            method: c.req.method,
            route: `${endpoint}/${path ?? ""}`,
            operation: type,
          });
        }
      },
    });
  };
  if (options.maxBodyBytes !== undefined) {
    const limit = bodyLimit({ maxSize: options.maxBodyBytes });
    app.use(endpoint, limit);
    app.use(`${endpoint}/*`, limit);
  }
  app.all(endpoint, handle);
  app.all(`${endpoint}/*`, handle);
}
