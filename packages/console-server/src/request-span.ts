import {
  context as otelContext,
  isSpanContextValid,
  propagation,
  SpanKind,
  SpanStatusCode,
  trace,
  type Span,
} from "@opentelemetry/api";
import { TRPCError } from "@trpc/server";
import type { Context, Env, Input } from "hono";
import { matchedRoutes } from "hono/route";

/**
 * Marks a span failed with the error's class and code only. Its message and
 * stack can quote request input, such as a flag value or a recipient address,
 * so they stay out of traces.
 */
export function recordSpanFailure(span: Span, error: unknown): void {
  const cause =
    error instanceof Error && error.cause instanceof Error
      ? error.cause
      : error;
  const type = cause instanceof Error ? cause.name : typeof cause;
  span.addEvent("exception", { "exception.type": type });
  span.setAttribute(
    "error.type",
    error instanceof TRPCError ? error.code : type,
  );
  span.setStatus({ code: SpanStatusCode.ERROR });
}

/**
 * The route pattern that answered, never the path itself. A catch-all
 * middleware (`*`, stored as `/*`) answering means no route matched.
 */
export function matchedRoute<E extends Env, P extends string, I extends Input>(
  c: Context<E, P, I>,
): string {
  const matched = matchedRoutes(c)[c.req.routeIndex]?.path;
  return matched === undefined || matched === "*" || matched === "/*"
    ? "unmatched"
    : matched;
}

/**
 * Runs `next` in a server span that continues an incoming `traceparent`. The
 * span records the method, path, route pattern and status: never the query
 * string, a header or a body. Returns the trace id, or `undefined` when the
 * process exports no traces.
 */
export async function traceRequest<
  E extends Env,
  P extends string,
  I extends Input,
>(
  c: Context<E, P, I>,
  options: {
    readonly tracerName: string;
    /** The route label, read once the request is answered. @default matchedRoute(c) */
    readonly route?: () => string;
  },
  next: () => Promise<void>,
): Promise<string | undefined> {
  const carrier = Object.fromEntries(c.req.raw.headers);
  const parent = propagation.extract(otelContext.active(), carrier);
  const tracer = trace.getTracer(options.tracerName);
  return otelContext.with(parent, async () =>
    tracer.startActiveSpan(
      c.req.method,
      {
        kind: SpanKind.SERVER,
        attributes: {
          "http.request.method": c.req.method,
          "url.path": c.req.path,
        },
      },
      async (span) => {
        try {
          await next();
          const route = options.route?.() ?? matchedRoute(c);
          span.updateName(`${c.req.method} ${route}`);
          span.setAttributes({
            "http.route": route,
            "http.response.status_code": c.res.status,
          });
          // A refusal (4xx) is an answer, not a failure of this service.
          if (c.error !== undefined && c.res.status >= 500)
            recordSpanFailure(span, c.error);
        } finally {
          span.end();
        }
        const spanContext = span.spanContext();
        return isSpanContextValid(spanContext)
          ? spanContext.traceId
          : undefined;
      },
    ),
  );
}
