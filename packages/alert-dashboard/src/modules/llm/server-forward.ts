import type { Context, Hono, MiddlewareHandler } from "hono";
import type { z } from "zod";

import {
  PRIVATE_HEADERS,
  authorizeRequest,
  sendUpstream,
  validationErrorResponse,
  type GatewayRuntime,
  type SendUpstream,
} from "./server-payload.ts";

type QueryValue = string | number;
export type QueryRecord = Record<
  string,
  QueryValue | readonly QueryValue[] | undefined
>;

/** The query, with a name that was repeated as a list of its values. */
export function queryInput(
  context: Context,
): Record<string, string | string[]> {
  return Object.fromEntries(
    Object.entries(context.req.queries()).map(([name, values]) => [
      name,
      values.length === 1 ? (values[0] ?? "") : values,
    ]),
  );
}

export function toSearchParams(values: QueryRecord): URLSearchParams {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    for (const entry of value === undefined ? [] : [value].flat()) {
      query.append(key, String(entry));
    }
  }
  return query;
}

export function parseJsonText<T>(
  context: Context,
  rawText: string,
  schema: z.ZodType<T>,
):
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly response: Response } {
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(rawText);
  } catch {
    return {
      ok: false,
      response: context.json(
        { error: "Invalid JSON body" },
        400,
        PRIVATE_HEADERS,
      ),
    };
  }
  const parsed = schema.safeParse(rawJson);
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, response: validationErrorResponse(context, parsed.error) };
}

export async function forwardGet(
  context: Context,
  runtime: GatewayRuntime,
  upstreamPath: string,
  send: SendUpstream = sendUpstream,
): Promise<Response> {
  const authFailure = await authorizeRequest(context, runtime);
  return authFailure ?? send(context, runtime, { method: "GET", upstreamPath });
}

export async function forwardValidatedPost<T>(
  context: Context,
  runtime: GatewayRuntime,
  upstreamPath: string,
  schema: z.ZodType<T>,
): Promise<Response> {
  const authFailure = await authorizeRequest(context, runtime);
  if (authFailure !== null) return authFailure;
  const parsed = parseJsonText(context, await context.req.text(), schema);
  return parsed.ok
    ? sendUpstream(context, runtime, {
        method: "POST",
        upstreamPath,
        body: JSON.stringify(parsed.data),
      })
    : parsed.response;
}

export function registerQueryGet(
  routes: Hono,
  options: {
    readonly path: string;
    readonly upstreamPath: string;
    readonly schema: z.ZodType<QueryRecord>;
    readonly runtime: GatewayRuntime;
    readonly send?: SendUpstream;
    readonly timeoutMs?: number;
  },
): void {
  const send = options.send ?? sendUpstream;
  routes.get(options.path, async (context) => {
    const authFailure = await authorizeRequest(context, options.runtime);
    if (authFailure !== null) return authFailure;
    const parsedQuery = options.schema.safeParse(queryInput(context));
    if (!parsedQuery.success)
      return validationErrorResponse(context, parsedQuery.error);
    const query = toSearchParams(parsedQuery.data);
    return send(context, options.runtime, {
      method: "GET",
      upstreamPath: options.upstreamPath,
      query,
      timeoutMs: options.timeoutMs,
    });
  });
}

export function registerUpsertPostPut<T>(
  routes: Hono,
  options: {
    readonly path: string;
    readonly upstreamPath: string;
    readonly schema: z.ZodType<T>;
    readonly writeLimit: MiddlewareHandler;
    readonly runtime: GatewayRuntime;
  },
): void {
  const handler = (c: Context) =>
    forwardValidatedPost(
      c,
      options.runtime,
      options.upstreamPath,
      options.schema,
    );
  routes.post(options.path, options.writeLimit, handler);
  routes.put(options.path, options.writeLimit, handler);
}
